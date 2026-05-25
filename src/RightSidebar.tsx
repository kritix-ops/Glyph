// Right-side session-history sidebar.
//
// M1: empty rail + lockstep open/close animation.
// M1.5: drag-resize (with [200, 600] clamp + persistence).
// M2: Glyph archive list, native context menu (open / pop out /
//     duplicate / delete).
// M3: Claude-native sessions from ~/.claude/projects/<encoded>/*.jsonl
//     in a second section, with current-project / all-projects scope
//     toggle and archive-dedupe done in App.tsx.
// M4 (this file's current state): search box at the top (Ctrl+K focuses
//     it when the sidebar is open), Today/Yesterday/This Week/Older
//     time grouping inside each section, and a "מוצמדות" pinned section
//     at the very top mixing Glyph + Claude pinned rows.
//
// Plan: _plans/2026-05-16-glyph-right-sidebar-sessions.md.
//
// This component lives in its own file because App.tsx is already
// ~13k lines and the render tree here keeps growing.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
// _plans/2026-05-26-todos.md PR3. Tasks section renders at the top
// of the sidebar's scrollable area when the active session has any
// todos. App.tsx provides the list + a single onTodoAction
// dispatcher that wraps todoStore's pure helpers.
import { TasksSection, type TodoAction } from './components/TasksSection'
import type { GlyphTodoList } from './todoStore'

// Cross-window drag-out detection. Trigger is a cursor-position poll
// started in dragstart - the instant the cursor leaves the source
// window the poll fires the pop-out, the Rust spawn handler starts a
// follow-cursor loop, and the new window tracks until mouse release.
// `cursorOutsideViewport` is the dragend backstop. See dragOutDetect.ts.
import { cursorOutsideViewport, startDragOutPoll } from './dragOutDetect'

// Minimal shape of a Glyph archive row this component needs. The real
// archivedSessions in App.tsx have many more fields - we accept the
// wider Session[] via structural compatibility and only read what's
// rendered here. `messages` is declared as the bare `{ text }` subset
// so the search filter can scan body content without RightSidebar
// pulling the full ChatMessage type from App.tsx.
export interface ArchivedRow {
  uid: string
  title: string
  color?: string | null
  hasUnread?: boolean
  archivedAt?: number
  pinned?: boolean
  messages?: ReadonlyArray<{ text?: string }>
}

// Shape mirrored from Rust's ClaudeProjectSessionMeta (serde rename_all
// = camelCase). Sessions come from `~/.claude/projects/<encoded>/*.jsonl`.
// `searchPreview` is the lowercased text already-extracted server-side
// from the head window - saves us scanning the JSONL again per
// keystroke.
export interface ClaudeNativeRow {
  sessionId: string
  projectDir: string
  filePath: string
  title: string
  firstTimestamp: string | null
  lastModified: number
  // The Rust side (ClaudeProjectSessionMeta::search_preview) always
  // produces a string — possibly empty when the head window had no text,
  // but never null. Marking this required keeps the App-side handler
  // signatures assignable to the sidebar's onOpenClaudeNative /
  // onContextMenuClaudeNative props without an unsafe cast.
  searchPreview: string
  // Glyph account whose `accounts/<uuid>/projects/` tree this session
  // was found under. `null` for legacy sessions in the global
  // `~/.claude/projects/`. Mirrors ClaudeProjectSessionMeta on the App
  // side — keeping the two shapes in sync lets the App-side handlers
  // (onOpenClaudeNative / onContextMenuClaudeNative) be passed in
  // directly without a cast. Used by the open-handler to stamp the
  // new tab with the right CLAUDE_CONFIG_DIR; missing it routes
  // --resume to the wrong account and the spawn fails.
  accountId: string | null
}

interface RightSidebarProps {
  width: number
  onClose: () => void
  onResizeStart: (event: ReactPointerEvent<HTMLElement>) => void
  onResizeMove: (event: ReactPointerEvent<HTMLElement>) => void
  onResizeEnd: (event: ReactPointerEvent<HTMLElement>) => void
  onResizeReset: () => void
  archivedSessions: ArchivedRow[]
  formatRelativeTime: (ts: number | undefined | null) => string
  onOpenArchived: (uid: string) => void
  onContextMenuArchived: (uid: string, e: React.MouseEvent) => void
  claudeNativeSessions: ClaudeNativeRow[]
  claudeNativeLoading: boolean
  claudeNativeError: string | null
  showAllProjects: boolean
  onToggleAllProjects: () => void
  onOpenClaudeNative: (row: ClaudeNativeRow) => void
  onContextMenuClaudeNative: (row: ClaudeNativeRow, e: React.MouseEvent) => void
  // M4: pinned Claude sessionIds. Driven by glyphSettings.claudePins
  // in App.tsx, derived once into a Set for O(1) lookup here.
  pinnedClaudeIds: Set<string>
  // Drag-out to a new window. The sidebar tracks which row is being
  // dragged and fires the corresponding handler when the cursor crosses
  // the document boundary (mirror of TabStrip's tear-off mechanic).
  // App.tsx resolves the id to the full row and routes to popOutArchived
  // / popOutClaudeNative.
  onDragOutArchive: (uid: string, screenPos: { x: number; y: number }) => void
  onDragOutClaude: (
    sessionId: string,
    screenPos: { x: number; y: number }
  ) => void
  // _plans/2026-05-26-todos.md PR3 + PR5. Active session's todo list
  // (App.tsx derives it once per render). The section is always
  // visible (including empty state with +Add affordance) when
  // `todosEnabled` is true — that's the master toggle from
  // chat.todos.enabled. When false, the section is suppressed
  // entirely; the underlying list state is preserved on Session
  // so flipping the toggle back on restores it instantly.
  activeTodoList?: GlyphTodoList | null
  activeSessionUid?: string
  onTodoAction?: (action: TodoAction) => void
  todosEnabled?: boolean
}

// Time bucket keys. Order in BUCKET_ORDER is the visual order in each
// section (Today first, Older last). Buckets bucketize each row by
// archivedAt (Glyph) or lastModified (Claude).
type TimeBucket = 'today' | 'yesterday' | 'thisWeek' | 'older'
const BUCKET_ORDER: TimeBucket[] = ['today', 'yesterday', 'thisWeek', 'older']
// Labels are looked up from i18n at render time so they flip with the
// active UI language. Keep the keys (today/yesterday/thisWeek/older)
// in sync with src/i18n/locales/{he,en}.ts: chrome.sidebar.buckets.

function getTimeBucket(ts: number | null | undefined): TimeBucket {
  if (!ts) return 'older'
  const now = new Date()
  const todayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime()
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000
  const weekStart = todayStart - 7 * 24 * 60 * 60 * 1000
  if (ts >= todayStart) return 'today'
  if (ts >= yesterdayStart) return 'yesterday'
  if (ts >= weekStart) return 'thisWeek'
  return 'older'
}

// Custom drag ghost for archive / Claude rows. Mirrors the tab strip's
// ghost (intentionally - drag-out from the sidebar should feel like
// drag-out from the tab strip). Element is attached offscreen,
// registered via setDragImage, and removed on the next tick after the
// browser has snapshotted it. Returns the element so the caller can
// clean it up; non-fatal if any step fails.
function buildDragGhost(title: string, color?: string | null): HTMLDivElement {
  const ghost = document.createElement('div')
  ghost.setAttribute('dir', 'auto')
  ghost.style.cssText = [
    'position: absolute',
    'top: -1000px',
    'left: -1000px',
    'padding: 8px 14px',
    'border-radius: 10px',
    'background: rgba(15, 23, 42, 0.92)',
    'color: white',
    'font: 600 13px/1.2 "Heebo", system-ui, -apple-system, "Segoe UI", sans-serif',
    'box-shadow: 0 8px 24px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08)',
    'pointer-events: none',
    'white-space: nowrap',
    'max-width: 240px',
    'overflow: hidden',
    'text-overflow: ellipsis',
    color ? `border-top: 3px solid ${color}` : '',
  ]
    .filter(Boolean)
    .join('; ')
  ghost.textContent = title
  document.body.appendChild(ghost)
  return ghost
}

export function RightSidebar({
  width,
  onClose,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  onResizeReset,
  archivedSessions,
  formatRelativeTime,
  onOpenArchived,
  onContextMenuArchived,
  claudeNativeSessions,
  claudeNativeLoading,
  claudeNativeError,
  showAllProjects,
  onToggleAllProjects,
  onOpenClaudeNative,
  onContextMenuClaudeNative,
  pinnedClaudeIds,
  onDragOutArchive,
  onDragOutClaude,
  activeTodoList,
  activeSessionUid,
  onTodoAction,
  todosEnabled,
}: RightSidebarProps) {
  const { t: tr } = useTranslation('chrome')
  useEffect(() => {
    console.info('[glyph right-sidebar] mount', { width })
    return () => {
      console.info('[glyph right-sidebar] unmount')
    }
  }, [width])

  // Logging effects below are gated by useRef comparisons so they only
  // emit when the user-visible state ACTUALLY changes - not on every
  // parent re-render that yields a new array reference. Without the
  // gate, an active streaming session in App.tsx produces hundreds of
  // identical "received" lines per second (every stream chunk re-runs
  // the upstream useMemo which yields a fresh empty array ref). Rule
  // 14 observability is preserved: real changes still log.
  const lastArchiveLogRef = useRef<{ count: number; firstUid: string | null }>({
    count: -1,
    firstUid: null,
  })
  useEffect(() => {
    const next = {
      count: archivedSessions.length,
      firstUid: archivedSessions[0]?.uid ?? null,
    }
    if (
      lastArchiveLogRef.current.count === next.count &&
      lastArchiveLogRef.current.firstUid === next.firstUid
    ) {
      return
    }
    lastArchiveLogRef.current = next
    console.info('[glyph sessions archive] sidebar received archive', {
      count: archivedSessions.length,
      uids: archivedSessions.slice(0, 3).map((a) => a.uid),
    })
  }, [archivedSessions])

  const lastClaudeLogRef = useRef<{ count: number; scope: string }>({
    count: -1,
    scope: '',
  })
  useEffect(() => {
    const scope = showAllProjects ? 'all' : 'current'
    if (
      lastClaudeLogRef.current.count === claudeNativeSessions.length &&
      lastClaudeLogRef.current.scope === scope
    ) {
      return
    }
    lastClaudeLogRef.current = { count: claudeNativeSessions.length, scope }
    console.info('[glyph sessions claude] sidebar received native', {
      count: claudeNativeSessions.length,
      scope,
    })
  }, [claudeNativeSessions, showAllProjects])

  // ── Drag-out to a new window ───────────────────────────────────────
  // Tear-off mechanic mirrors TabStrip: a cursor-position poll
  // started in dragstart fires the pop-out the instant the cursor
  // leaves the source window, and Rust's spawn handler starts a
  // follow-cursor loop that tracks the new window with the still-
  // held cursor until the user releases the mouse button. dragend
  // is a backstop for the case where the poll missed the boundary
  // crossing.
  //
  // Refs:
  //   - draggingArchiveUidRef / draggingClaudeIdRef: which row's
  //     drag is in flight; gates "is this drag still being tracked"
  //     so a cancelled drag (release inside the window) is a no-op.
  //   - draggingScreenPosRef: last-seen cursor coords used by the
  //     dragend backstop if dragend's own screenX/Y read 0,0.
  //   - dragPollStopRef: stop-fn for the poll. Only one row drags
  //     at a time across both sections, so one ref serves both.
  const draggingArchiveUidRef = useRef<string | null>(null)
  const draggingClaudeIdRef = useRef<string | null>(null)
  const draggingScreenPosRef = useRef<{ x: number; y: number } | null>(null)
  const dragPollStopRef = useRef<(() => void) | null>(null)
  // Hold onDragOut props in refs so the document-level dragover
  // listener (installed once on mount) always sees the latest closure
  // without re-binding. Same pattern the TabStrip uses.
  const onDragOutArchiveRef = useRef(onDragOutArchive)
  const onDragOutClaudeRef = useRef(onDragOutClaude)
  useEffect(() => {
    onDragOutArchiveRef.current = onDragOutArchive
    onDragOutClaudeRef.current = onDragOutClaude
  })
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      // Capture latest cursor coords during the drag - used as the
      // dragend fallback when dragend's own screenX/Y are unreliable.
      if (
        (draggingArchiveUidRef.current || draggingClaudeIdRef.current) &&
        (e.screenX || e.screenY)
      ) {
        draggingScreenPosRef.current = { x: e.screenX, y: e.screenY }
      }
    }
    document.addEventListener('dragover', onDragOver)
    return () => {
      document.removeEventListener('dragover', onDragOver)
    }
  }, [])

  // ── Search ─────────────────────────────────────────────────────────
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Ctrl+K focus dispatched from App.tsx via custom event so the
  // global Ctrl+K handler can stay in one place. Esc inside the
  // input clears the query and blurs the input.
  useEffect(() => {
    const onFocus = () => {
      console.info('[glyph right-sidebar resize] (n/a) focus search via Ctrl+K')
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
    window.addEventListener('glyph:focus-sidebar-search', onFocus)
    return () =>
      window.removeEventListener('glyph:focus-sidebar-search', onFocus)
  }, [])

  const normalizedQuery = query.trim().toLowerCase()

  // Match against title + body content. For Glyph archive we walk the
  // in-memory messages array. For Claude native we use the server-
  // computed lowercased searchPreview (the JSONL head window's text).
  // Both are bounded - archive messages live in React state regardless;
  // claude previews cap at ~16 KB per session, server-side.
  const archiveMatches = (row: ArchivedRow): boolean => {
    if (!normalizedQuery) return true
    if (row.title.toLowerCase().includes(normalizedQuery)) return true
    if (!row.messages) return false
    for (const m of row.messages) {
      if (m.text && m.text.toLowerCase().includes(normalizedQuery)) return true
    }
    return false
  }
  const claudeMatches = (row: ClaudeNativeRow): boolean => {
    if (!normalizedQuery) return true
    if (row.title.toLowerCase().includes(normalizedQuery)) return true
    if (row.searchPreview && row.searchPreview.includes(normalizedQuery))
      return true
    return false
  }

  // ── Filter + sort + partition by pin / bucket ─────────────────────
  const archiveSortedDesc = useMemo(
    () =>
      [...archivedSessions].sort(
        (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
      ),
    [archivedSessions]
  )
  const archiveAfterQuery = useMemo(
    () => archiveSortedDesc.filter(archiveMatches),
    // archiveMatches reads normalizedQuery via closure; re-run when query changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [archiveSortedDesc, normalizedQuery]
  )
  const claudeAfterQuery = useMemo(
    () => claudeNativeSessions.filter(claudeMatches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [claudeNativeSessions, normalizedQuery]
  )

  const pinnedArchive = useMemo(
    () => archiveAfterQuery.filter((r) => r.pinned),
    [archiveAfterQuery]
  )
  const unpinnedArchive = useMemo(
    () => archiveAfterQuery.filter((r) => !r.pinned),
    [archiveAfterQuery]
  )
  const pinnedClaude = useMemo(
    () => claudeAfterQuery.filter((r) => pinnedClaudeIds.has(r.sessionId)),
    [claudeAfterQuery, pinnedClaudeIds]
  )
  const unpinnedClaude = useMemo(
    () => claudeAfterQuery.filter((r) => !pinnedClaudeIds.has(r.sessionId)),
    [claudeAfterQuery, pinnedClaudeIds]
  )

  const archiveByBucket = useMemo(() => {
    const buckets: Record<TimeBucket, ArchivedRow[]> = {
      today: [],
      yesterday: [],
      thisWeek: [],
      older: [],
    }
    for (const row of unpinnedArchive) {
      buckets[getTimeBucket(row.archivedAt)].push(row)
    }
    return buckets
  }, [unpinnedArchive])

  const claudeByBucket = useMemo(() => {
    const buckets: Record<TimeBucket, ClaudeNativeRow[]> = {
      today: [],
      yesterday: [],
      thisWeek: [],
      older: [],
    }
    for (const row of unpinnedClaude) {
      buckets[getTimeBucket(row.lastModified)].push(row)
    }
    return buckets
  }, [unpinnedClaude])

  // Merged pinned rows for the top section. Each pin keeps its kind so
  // the row renderer routes to the right click / contextmenu handler.
  type PinnedEntry =
    | { kind: 'archive'; row: ArchivedRow; ts: number }
    | { kind: 'claude'; row: ClaudeNativeRow; ts: number }
  const pinnedRows = useMemo<PinnedEntry[]>(() => {
    const merged: PinnedEntry[] = [
      ...pinnedArchive.map((row) => ({
        kind: 'archive' as const,
        row,
        ts: row.archivedAt ?? 0,
      })),
      ...pinnedClaude.map((row) => ({
        kind: 'claude' as const,
        row,
        ts: row.lastModified,
      })),
    ]
    merged.sort((a, b) => b.ts - a.ts)
    return merged
  }, [pinnedArchive, pinnedClaude])

  const totalVisible =
    pinnedRows.length + unpinnedArchive.length + unpinnedClaude.length

  // ── Row renderers (closure-captured callbacks) ────────────────────
  function renderArchiveRow(row: ArchivedRow): ReactNode {
    return (
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          // text/plain is the most widely-honored MIME for cross-WebView
          // drag payloads; the custom MIME is for future drop-target use.
          try {
            e.dataTransfer.setData('text/plain', row.uid)
            e.dataTransfer.setData('application/glyph-archive-uid', row.uid)
          } catch {
            // Some platforms throw on multiple setData calls - non-fatal.
          }
          e.dataTransfer.effectAllowed = 'move'
          try {
            const ghost = buildDragGhost(row.title, row.color ?? null)
            e.dataTransfer.setDragImage(ghost, 12, 14)
            setTimeout(() => {
              if (ghost.parentNode) ghost.parentNode.removeChild(ghost)
            }, 0)
          } catch (err) {
            console.warn(
              '[glyph sessions archive] setDragImage failed:',
              err
            )
          }
          draggingArchiveUidRef.current = row.uid
          draggingClaudeIdRef.current = null
          draggingScreenPosRef.current = { x: e.screenX, y: e.screenY }
          console.info('[glyph sessions archive] drag start', {
            uid: row.uid,
            screenX: e.screenX,
            screenY: e.screenY,
          })
          dragPollStopRef.current?.()
          dragPollStopRef.current = startDragOutPoll({
            isDragging: () => draggingArchiveUidRef.current === row.uid,
            onLeave: (cursor) => {
              console.info(
                '[glyph sessions archive] drag-out triggered (poll)',
                { uid: row.uid, cursor }
              )
              draggingArchiveUidRef.current = null
              draggingScreenPosRef.current = null
              onDragOutArchiveRef.current(row.uid, cursor)
            },
          })
        }}
        onDragEnd={(e) => {
          // Three release paths:
          //   1. Poll already popped out (ref is null) → no-op.
          //   2. Released INSIDE Glyph → cancel drag, keep row.
          //   3. Released OUTSIDE the window but poll missed → fire
          //      pop-out here with this event's coords.
          const stillTracking = draggingArchiveUidRef.current === row.uid
          const releasedOutside = cursorOutsideViewport(e)
          if (stillTracking && releasedOutside) {
            const pos = draggingScreenPosRef.current ?? {
              x: e.screenX,
              y: e.screenY,
            }
            console.info(
              '[glyph sessions archive] drag-out triggered (dragend fallback)',
              { uid: row.uid, pos }
            )
            onDragOutArchiveRef.current(row.uid, pos)
          } else if (stillTracking) {
            console.info('[glyph sessions archive] drag end (in-window)', {
              uid: row.uid,
            })
          }
          draggingArchiveUidRef.current = null
          draggingScreenPosRef.current = null
          dragPollStopRef.current?.()
          dragPollStopRef.current = null
        }}
        onClick={() => onOpenArchived(row.uid)}
        onContextMenu={(e) => {
          e.preventDefault()
          onContextMenuArchived(row.uid, e)
        }}
        className="w-full text-right border-s-4 ps-3 pe-3 py-2 hover:bg-surface-3 active:bg-surface-3 flex flex-col gap-0.5 select-none transition-colors"
        style={{ borderInlineStartColor: row.color || 'transparent' }}
        title={row.title}
        aria-label={tr('sidebar.openItemAria', { title: row.title })}
      >
        <span className="flex items-baseline justify-between gap-2">
          <span
            className="text-sm font-medium text-fg-1 truncate"
            dir="auto"
          >
            {row.title}
          </span>
          {row.hasUnread && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0"
              aria-label={tr('sidebar.unreadAria')}
            />
          )}
        </span>
        <span className="text-xs text-fg-2">
          {formatRelativeTime(row.archivedAt)}
        </span>
      </button>
    )
  }

  function renderClaudeRow(row: ClaudeNativeRow): ReactNode {
    return (
      <button
        type="button"
        draggable
        onDragStart={(e) => {
          try {
            e.dataTransfer.setData('text/plain', row.sessionId)
            e.dataTransfer.setData(
              'application/glyph-claude-session-id',
              row.sessionId
            )
          } catch {
            // Non-fatal - see archive variant.
          }
          e.dataTransfer.effectAllowed = 'move'
          try {
            const ghost = buildDragGhost(row.title)
            e.dataTransfer.setDragImage(ghost, 12, 14)
            setTimeout(() => {
              if (ghost.parentNode) ghost.parentNode.removeChild(ghost)
            }, 0)
          } catch (err) {
            console.warn(
              '[glyph sessions claude] setDragImage failed:',
              err
            )
          }
          draggingClaudeIdRef.current = row.sessionId
          draggingArchiveUidRef.current = null
          draggingScreenPosRef.current = { x: e.screenX, y: e.screenY }
          console.info('[glyph sessions claude] drag start', {
            sessionId: row.sessionId,
            screenX: e.screenX,
            screenY: e.screenY,
          })
          dragPollStopRef.current?.()
          dragPollStopRef.current = startDragOutPoll({
            isDragging: () => draggingClaudeIdRef.current === row.sessionId,
            onLeave: (cursor) => {
              console.info(
                '[glyph sessions claude] drag-out triggered (poll)',
                { sessionId: row.sessionId, cursor }
              )
              draggingClaudeIdRef.current = null
              draggingScreenPosRef.current = null
              onDragOutClaudeRef.current(row.sessionId, cursor)
            },
          })
        }}
        onDragEnd={(e) => {
          // See archive-row onDragEnd for the three release paths.
          const stillTracking = draggingClaudeIdRef.current === row.sessionId
          const releasedOutside = cursorOutsideViewport(e)
          if (stillTracking && releasedOutside) {
            const pos = draggingScreenPosRef.current ?? {
              x: e.screenX,
              y: e.screenY,
            }
            console.info(
              '[glyph sessions claude] drag-out triggered (dragend fallback)',
              { sessionId: row.sessionId, pos }
            )
            onDragOutClaudeRef.current(row.sessionId, pos)
          } else if (stillTracking) {
            console.info('[glyph sessions claude] drag end (in-window)', {
              sessionId: row.sessionId,
            })
          }
          draggingClaudeIdRef.current = null
          draggingScreenPosRef.current = null
          dragPollStopRef.current?.()
          dragPollStopRef.current = null
        }}
        onClick={() => onOpenClaudeNative(row)}
        onContextMenu={(e) => {
          e.preventDefault()
          onContextMenuClaudeNative(row, e)
        }}
        className="w-full text-right border-s-4 border-transparent ps-3 pe-3 py-2 hover:bg-surface-3 active:bg-surface-3 flex flex-col gap-0.5 select-none transition-colors"
        title={row.title}
        aria-label={tr('sidebar.openItemAria', { title: row.title })}
      >
        <span
          className="text-sm font-medium text-fg-1 truncate"
          dir="auto"
        >
          {row.title}
        </span>
        <span className="text-xs text-fg-2 flex items-baseline gap-2">
          <span>{formatRelativeTime(row.lastModified)}</span>
          {showAllProjects && (
            <span
              className="truncate text-fg-3"
              dir="ltr"
              title={row.projectDir}
            >
              {row.projectDir}
            </span>
          )}
        </span>
      </button>
    )
  }

  // ── Render ────────────────────────────────────────────────────────
  return (
    // Direction inherits from <html dir>. With logical-side classes
    // (border-s, ms-/me-) the sidebar pins to the END side of the
    // window in both LTR and RTL: visual right in Hebrew, visual left
    // in English. Drag handle (below) is now positioned on the
    // inline-start edge — the side facing the chat surface — in
    // both directions via inset-inline-start.
    <aside
      style={{ width }}
      className="relative h-full flex flex-col bg-surface-2 text-fg-1"
      aria-label={tr('sidebar.ariaLabel')}
    >
      <div
        onPointerDown={onResizeStart}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        onPointerCancel={onResizeEnd}
        onDoubleClick={onResizeReset}
        className="absolute top-0 start-0 h-full w-[7px] cursor-col-resize z-10 group"
        title={tr('sidebar.resizeTitle')}
        aria-label={tr('sidebar.resizeAria')}
        role="separator"
        aria-orientation="vertical"
      >
        <div className="absolute top-0 start-0 h-full w-px bg-border-strong group-hover:bg-sky-400 transition-colors" />
      </div>

      <header className="flex items-center justify-between px-3 py-2 border-b border-default">
        <h2 className="text-sm font-semibold select-none">{tr('sidebar.title')}</h2>
        <button
          onClick={onClose}
          className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-3 text-fg-2 hover:text-fg-1 transition-colors"
          title={tr('sidebar.closeTitle')}
          aria-label={tr('sidebar.closeAria')}
        >
          <span className="text-base leading-none">×</span>
        </button>
      </header>

      <div className="px-3 py-2 border-b border-default flex items-center justify-between text-xs">
        <button
          type="button"
          onClick={onToggleAllProjects}
          className="text-fg-2 hover:text-fg-1 underline-offset-2 hover:underline"
          title={
            showAllProjects
              ? tr('sidebar.scopeShowCurrent')
              : tr('sidebar.scopeShowAll')
          }
        >
          {showAllProjects ? tr('sidebar.scopeCurrent') : tr('sidebar.scopeAll')}
        </button>
        {claudeNativeLoading && (
          <span className="text-fg-3" aria-live="polite">
            {tr('sidebar.loading')}
          </span>
        )}
      </div>

      <div className="px-3 py-2 border-b border-default">
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc inside the input clears the query and blurs without
            // bubbling to App's global Escape handlers (which would
            // otherwise interpret the press as a cancel-something).
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              e.stopPropagation()
              console.info('[glyph sessions search] clear via Escape', {
                hadQuery: query,
              })
              setQuery('')
              ;(e.target as HTMLInputElement).blur()
            }
          }}
          placeholder={tr('sidebar.search')}
          className="w-full px-2 py-1 text-xs bg-surface-0 border border-default rounded focus:outline-none focus:ring-2 focus:ring-sky-200 focus:border-sky-400 placeholder:text-fg-3"
          dir="auto"
          spellCheck={false}
        />
      </div>

      <div className="flex-1 overflow-y-auto">
        {/* _plans/2026-05-26-todos.md PR3 + PR5. Tasks render above
            every archive list so the user's current plan is the
            first thing they see when they open the sidebar. The
            section ALWAYS shows (empty state included) when todos
            is enabled — that's how the user can bootstrap a manual
            list before Claude writes anything. Suppressed entirely
            when the master `chat.todos.enabled` is off; the
            underlying todoList state is preserved across the
            toggle. */}
        {onTodoAction && activeSessionUid && todosEnabled !== false && (
          <TasksSection
            list={activeTodoList}
            sessionUid={activeSessionUid}
            onAction={onTodoAction}
          />
        )}

        {claudeNativeError && (
          <div className="px-3 py-2 mx-3 mt-3 rounded border border-red-200 bg-red-50 text-xs text-red-700">
            {tr('sidebar.loadError')} <span dir="ltr">{claudeNativeError}</span>
          </div>
        )}

        {pinnedRows.length > 0 && (
          <section>
            <h3 className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-fg-1 select-none bg-surface-3">
              {tr('sidebar.pinned')}
            </h3>
            <ul>
              {pinnedRows.map((entry) => (
                <li
                  key={
                    entry.kind === 'archive'
                      ? `archive-${entry.row.uid}`
                      : `claude-${entry.row.sessionId}`
                  }
                >
                  {entry.kind === 'archive'
                    ? renderArchiveRow(entry.row)
                    : renderClaudeRow(entry.row)}
                </li>
              ))}
            </ul>
          </section>
        )}

        {unpinnedArchive.length > 0 && (
          <section>
            <h3 className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-fg-1 select-none bg-surface-3">
              {tr('sidebar.recentlyOpened')}
            </h3>
            {BUCKET_ORDER.map((bucket) => {
              const rows = archiveByBucket[bucket]
              if (rows.length === 0) return null
              return (
                <div key={`archive-${bucket}`}>
                  <h4 className="px-3 pt-2 pb-1 text-[10px] font-semibold text-fg-2 select-none">
                    {tr(`sidebar.buckets.${bucket}`)}
                  </h4>
                  <ul>
                    {rows.map((row) => (
                      <li key={row.uid}>{renderArchiveRow(row)}</li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </section>
        )}

        {unpinnedClaude.length > 0 && (
          <section>
            <h3 className="px-3 py-2 text-xs font-bold uppercase tracking-wider text-fg-1 select-none bg-surface-3">
              {tr('sidebar.fromSystem')}
              {showAllProjects && (
                <span className="ms-2 font-normal text-fg-2 normal-case tracking-normal">
                  {tr('sidebar.fromSystemAllProjects')}
                </span>
              )}
            </h3>
            {BUCKET_ORDER.map((bucket) => {
              const rows = claudeByBucket[bucket]
              if (rows.length === 0) return null
              return (
                <div key={`claude-${bucket}`}>
                  <h4 className="px-3 pt-2 pb-1 text-[10px] font-semibold text-fg-2 select-none">
                    {tr(`sidebar.buckets.${bucket}`)}
                  </h4>
                  <ul>
                    {rows.map((row) => (
                      <li key={row.sessionId}>{renderClaudeRow(row)}</li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </section>
        )}

        {totalVisible === 0 && !claudeNativeLoading && !claudeNativeError && (
          <div className="px-4 py-8 text-center text-sm text-fg-2">
            {normalizedQuery ? (
              <p>{tr('sidebar.emptyQuery', { query })}</p>
            ) : (
              <>
                <p>{tr('sidebar.empty1')}</p>
                <p className="mt-2 text-xs text-fg-3">{tr('sidebar.empty2')}</p>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
