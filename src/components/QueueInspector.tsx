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
  // Edit-in-place save. The App-side handler stamps editedAtMs and
  // mirrors the new text onto the matching pending bubble. Position
  // in the queue is preserved.
  onEditSave: (id: string, newText: string) => void
  // One-step reorder. Called when the user clicks the row's up/down
  // arrow. The handler is bounds-safe; this component just disables
  // the arrows at the edges for visual clarity.
  onReorder: (id: string, direction: 'up' | 'down') => void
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
  onEditSave,
  onReorder,
}: QueueInspectorProps) {
  const { t } = useTranslation(['chat', 'common'])
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  // Edit-in-place state. Only one row can be edited at a time. Click
  // a row's preview text → editingId becomes that id, editingText is
  // seeded with the current text. Save fires onEditSave(id, newText)
  // and clears the edit state; cancel just clears.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState<string>('')

  // If the edited item is drained or removed while edit mode is open,
  // bail cleanly so the textarea doesn't reference a phantom id. The
  // user's edit-in-progress is lost — they were warned by the missing
  // item from the row list — and the next click can start fresh.
  useEffect(() => {
    if (editingId && !items.some((i) => i.id === editingId)) {
      console.info('[glyph queue] item edit cancel', {
        sessionUid,
        id: editingId,
        reason: 'item-vanished',
      })
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: derived-state cleanup; the edited item has disappeared from the queue (drained or removed), so the editingId is now stale and must be cleared. Matches App.tsx's set-state-in-effect call sites for the same pattern (auto-close when external state invalidates the open flag).
      setEditingId(null)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: paired with the editingId clear above for the same derived-state cleanup.
      setEditingText('')
    }
  }, [editingId, items, sessionUid])

  // Auto-focus the textarea the moment we enter edit mode. The
  // setTimeout(0) defers focus until after React commits the textarea
  // into the DOM so .focus() targets a real element.
  useEffect(() => {
    if (!editingId) return
    const handle = window.setTimeout(() => {
      textareaRef.current?.focus()
      // Move caret to end so the user can keep typing without
      // selecting-and-overwriting the existing content.
      const el = textareaRef.current
      if (el) {
        const end = el.value.length
        el.setSelectionRange(end, end)
      }
    }, 0)
    return () => window.clearTimeout(handle)
  }, [editingId])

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
          items.map((item, idx) => {
            const isEditing = editingId === item.id
            const canMoveUp = idx > 0
            const canMoveDown = idx < items.length - 1
            const collapsed = item.text.replace(/\s+/g, ' ').trim()
            const dir = detectDir(collapsed)
            const truncated =
              collapsed.length > PREVIEW_MAX
                ? collapsed.slice(0, PREVIEW_MAX) + '…'
                : collapsed
            const startEdit = () => {
              console.info('[glyph queue] item edit start', {
                sessionUid,
                id: item.id,
                lenBefore: item.text.length,
              })
              setEditingId(item.id)
              setEditingText(item.text)
            }
            const commitEdit = () => {
              const next = editingText
              // Empty / whitespace-only edits are treated as "I changed
              // my mind, but I don't want to lose the message either."
              // Decision: keep the original text, close the editor,
              // log as a cancel. Sending a queued message that's
              // effectively blank would just produce a confusing
              // empty bubble on Claude's side once it drains.
              if (next.trim() === '') {
                console.info('[glyph queue] item edit cancel', {
                  sessionUid,
                  id: item.id,
                  reason: 'empty-text',
                })
                setEditingId(null)
                setEditingText('')
                return
              }
              // No-change edits skip the editedAtMs stamp so we don't
              // pollute the <glyph:queued/> tag with a phantom edit
              // marker on a save the user didn't actually change.
              if (next === item.text) {
                console.info('[glyph queue] item edit cancel', {
                  sessionUid,
                  id: item.id,
                  reason: 'unchanged',
                })
              } else {
                onEditSave(item.id, next)
              }
              setEditingId(null)
              setEditingText('')
            }
            const cancelEdit = () => {
              console.info('[glyph queue] item edit cancel', {
                sessionUid,
                id: item.id,
                reason: 'user-cancel',
              })
              setEditingId(null)
              setEditingText('')
            }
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
                  {isEditing ? (
                    <>
                      <textarea
                        ref={textareaRef}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        onKeyDown={(e) => {
                          // Cmd+Enter / Ctrl+Enter saves. Mirrors the
                          // composer's submit shortcut so muscle memory
                          // carries over.
                          if (
                            e.key === 'Enter' &&
                            (e.ctrlKey || e.metaKey)
                          ) {
                            e.preventDefault()
                            commitEdit()
                            return
                          }
                          // Esc cancels edit. stopPropagation so the
                          // popover's global Esc handler doesn't ALSO
                          // close the whole inspector — the user only
                          // wanted to back out of this row's edit.
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            cancelEdit()
                          }
                        }}
                        aria-label={t('chat:queue.inspector.editPlaceholder')}
                        dir="auto"
                        rows={4}
                        className="w-full text-sm text-fg-1 bg-surface-0 border border-amber-300 rounded-md p-2 focus:outline-none focus:ring-2 focus:ring-amber-400"
                      />
                      <div className="flex items-center gap-2 mt-2 justify-end">
                        <button
                          type="button"
                          onClick={cancelEdit}
                          className="text-xs px-3 py-1 rounded-md text-fg-2 hover:bg-fg-3/10 focus:outline-none focus:ring-2 focus:ring-fg-3/40"
                        >
                          {t('chat:queue.inspector.cancel')}
                        </button>
                        <button
                          type="button"
                          onClick={commitEdit}
                          className="text-xs px-3 py-1 rounded-md bg-amber-600 text-white hover:bg-amber-700 focus:outline-none focus:ring-2 focus:ring-amber-300"
                        >
                          {t('chat:queue.inspector.save')}
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={startEdit}
                      aria-label={t('chat:queue.inspector.edit')}
                      dir={dir}
                      className="w-full text-start text-sm text-fg-1 truncate cursor-text rounded-sm hover:bg-amber-50 focus:outline-none focus:ring-2 focus:ring-amber-300"
                      title={collapsed}
                    >
                      {truncated || ' '}
                    </button>
                  )}
                </div>
                {!isEditing && (
                  <div className="flex items-center gap-1 shrink-0">
                    {/* Up / Down arrows for one-step reorder. Direction-
                        agnostic glyphs (vertical), so RTL doesn't flip
                        them. Disabled (not just hidden) at the edges so
                        the button row stays a stable width — the eye
                        doesn't have to re-find the send-now / remove
                        controls as items move around. */}
                    <button
                      type="button"
                      onClick={() => onReorder(item.id, 'up')}
                      disabled={!canMoveUp}
                      aria-label={t('chat:queue.inspector.moveUp')}
                      title={t('chat:queue.inspector.moveUp')}
                      className="text-xs px-1.5 py-1 rounded-md text-fg-2 hover:bg-amber-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-amber-300"
                    >
                      <span aria-hidden>▲</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onReorder(item.id, 'down')}
                      disabled={!canMoveDown}
                      aria-label={t('chat:queue.inspector.moveDown')}
                      title={t('chat:queue.inspector.moveDown')}
                      className="text-xs px-1.5 py-1 rounded-md text-fg-2 hover:bg-amber-100 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-amber-300"
                    >
                      <span aria-hidden>▼</span>
                    </button>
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
                )}
              </li>
            )
          })
        )}
      </ul>
    </div>
  )
}
