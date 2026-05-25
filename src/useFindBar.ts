// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Owns the in-session find (Ctrl+F) state machine: query, opts,
// scan results, the active-match cursor, peek-list visibility, and
// the four effects that drive it (debounced scan, scroll-into-view,
// Ctrl+G next/prev sibling, tab-switch clear). Plus the three
// handlers FindBar invokes (advance, jumpTo, close).
//
// Why this is a hook and not a component: the find state has to
// flow into every bubble renderer (each one decides whether one of
// its marks is the active match), so the state lives at the App
// boundary. Pulling it into a hook puts the four useEffects and
// three handlers next to the state they mutate instead of
// scattering them across a thousand lines of App.tsx.
//
// The two refs (savedScrollTop, navigated) are exposed back to
// App so the central chord dispatcher can prime them before
// flipping `findOpen` true (the chord-handler case for
// 'findInSession' captures the chat's pre-find scroll position so
// `handleFindClose` can restore it).
//
// See _plans/2026-05-16-in-session-search.md for the original
// in-session-search design.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import type { ChatMessage } from './App'
import {
  compilePattern,
  findMatchesInSession,
  groupMatchesByMessage,
  DEFAULT_OPTS as DEFAULT_FIND_OPTS,
  type Match as FindMatch,
  type SearchOpts as FindOpts,
  type ScanStatus as FindStatus,
} from './searchEngine'

export interface UseFindBarParams {
  activeUid: string
  messages: ChatMessage[]
  // _plans/2026-05-24-hide-bubbles.md Phase 8 follow-up. Message IDs
  // the user has hidden from view. The scan filters these out before
  // running the engine so the find-bar counter never advertises
  // matches in bubbles the user can't actually see. Optional —
  // sessions without hides pass nothing and behavior is unchanged.
  hiddenMessageIds?: string[]
  scrollRef: RefObject<HTMLDivElement | null>
}

export interface FindBarState {
  findOpen: boolean
  findQuery: string
  findOpts: FindOpts
  findMatches: FindMatch[]
  findActiveIndex: number
  findStatus: FindStatus
  findError: string | null
  findDurationMs: number
  findPeekOpen: boolean
  findPattern: ReturnType<typeof compilePattern>
  findHighlightsByMessage: Map<string, FindMatch[]>
  findActiveMatch: FindMatch | null
  setFindOpen: React.Dispatch<React.SetStateAction<boolean>>
  setFindQuery: React.Dispatch<React.SetStateAction<string>>
  setFindOpts: React.Dispatch<React.SetStateAction<FindOpts>>
  setFindPeekOpen: React.Dispatch<React.SetStateAction<boolean>>
  findSavedScrollTopRef: MutableRefObject<number | null>
  findNavigatedRef: MutableRefObject<boolean>
  handleFindAdvance: (dir: 'next' | 'prev') => void
  handleFindJumpTo: (globalIndex: number) => void
  handleFindClose: () => void
}

export function useFindBar(params: UseFindBarParams): FindBarState {
  const { activeUid, messages, hiddenMessageIds, scrollRef } = params

  // Search is a transient UI mode on top of the active session - NOT
  // persisted, NOT shared across tabs. Switching tabs clears it.
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findOpts, setFindOpts] = useState<FindOpts>(DEFAULT_FIND_OPTS)
  const [findMatches, setFindMatches] = useState<FindMatch[]>([])
  const [findActiveIndex, setFindActiveIndex] = useState(0)
  const [findStatus, setFindStatus] = useState<FindStatus>('no-query')
  const [findError, setFindError] = useState<string | null>(null)
  const [findDurationMs, setFindDurationMs] = useState(0)
  const [findPeekOpen, setFindPeekOpen] = useState(false)
  // Saved scrollTop captured when the bar opens - restored on close
  // unless the user has navigated to a match (in which case they want
  // to stay where they landed).
  const findSavedScrollTopRef = useRef<number | null>(null)
  // Bumps every time the user navigates to a match. The scroll-into-view
  // effect listens for this so a re-click of the same row (same
  // activeIndex) still scrolls.
  const [findScrollNonce, setFindScrollNonce] = useState(0)
  // Suppress restore on close when the user actively jumped to a match.
  const findNavigatedRef = useRef(false)

  // Compile the regex from the current query + opts. Memoized so the
  // bar's regex-error visualization is in sync with the actual scan
  // without re-compiling on every render.
  const findPattern = useMemo(
    () => compilePattern(findQuery, findOpts),
    [findQuery, findOpts]
  )

  // Re-scan whenever query/opts change, when the active session's
  // messages change, or when the user switches tabs. Debounced 80 ms
  // so single keystrokes don't kick off scans - the regex-DoS guard
  // inside findMatchesInSession also bounds scan time at 250 ms total.
  useEffect(() => {
    if (!findOpen) return
    const handle = setTimeout(() => {
      const t0 = performance.now()
      // Filter out hidden bubbles before scanning so the find-bar
      // counter never advertises matches inside bubbles the user
      // can't see. The plan flagged the alternative ("count but
      // badge as hidden") as a v1.1 option — skipping is the lazier,
      // more honest default.
      const hidden =
        hiddenMessageIds && hiddenMessageIds.length > 0
          ? new Set(hiddenMessageIds)
          : null
      const visible = hidden
        ? messages.filter((m) => !hidden.has(m.id))
        : messages
      const result = findMatchesInSession(visible, findOpts, findPattern)
      // Privacy: log the query LENGTH and result shape, never the query
      // text itself - the find input can contain anything the user has
      // pasted, including secrets.
      console.info('[glyph find] scan done', {
        len: findQuery.length,
        opts: findOpts,
        matchCount: result.matches.length,
        status: result.status,
        durationMs: Math.round(performance.now() - t0),
        hiddenSkipped: hidden ? messages.length - visible.length : 0,
      })
      setFindMatches(result.matches)
      setFindStatus(result.status)
      setFindError(result.error)
      setFindDurationMs(result.durationMs)
      // Reset active match to the first hit on every fresh scan so the
      // counter shows "1 / N" and the viewport jumps to the first match.
      // This is the per-keystroke-scroll trigger.
      if (result.matches.length > 0) {
        setFindActiveIndex(0)
        setFindScrollNonce((n) => n + 1)
      } else {
        setFindActiveIndex(0)
      }
    }, 80)
    return () => clearTimeout(handle)
  }, [
    findOpen,
    findQuery,
    findOpts,
    findPattern,
    messages,
    hiddenMessageIds,
    activeUid,
  ])

  // Scroll the currently-active match into view. Uses data attributes
  // emitted by HighlightedText / the rehype plugin. Falls back to
  // scrolling to the parent bubble (data-message-id) when a specific
  // mark isn't found (can happen for engine matches inside markdown
  // syntax that the rehype plugin couldn't render).
  useEffect(() => {
    if (!findOpen) return
    if (findMatches.length === 0) return
    const match = findMatches[findActiveIndex]
    if (!match) return
    // Wait one frame so React commits the new active-mark className
    // before we measure / scroll. requestAnimationFrame is enough.
    const raf = requestAnimationFrame(() => {
      const selector = `[data-message-id="${match.messageId}"][data-field="${match.field}"][data-local-index="${match.localIndex}"]`
      const target =
        document.querySelector<HTMLElement>(selector) ??
        document.querySelector<HTMLElement>(
          `[data-message-id="${match.messageId}"]`
        )
      if (target) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        console.info('[glyph find] scroll', {
          index: findActiveIndex,
          total: findMatches.length,
          messageId: match.messageId,
          field: match.field,
          hitMark: target.matches('mark'),
        })
      } else {
        console.info('[glyph find] scroll target missing', {
          selector,
          fallback: false,
        })
      }
    })
    return () => cancelAnimationFrame(raf)
    // findScrollNonce bumps on explicit user navigation (Enter / arrow /
    // peek-row click); we want the effect to re-fire even when the
    // index didn't change (e.g. re-clicking the same active row).
  }, [findActiveIndex, findScrollNonce, findOpen, findMatches])

  // Global find-sibling handler. Ctrl+F itself is now routed through
  // the central chord dispatcher (PR-4: findInSession is rebindable),
  // so this useEffect handles only the not-rebindable next/prev result
  // shortcuts that depend on the find-state closure here.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 'g' && findOpen && findMatches.length > 0) {
        e.preventDefault()
        const next = e.shiftKey
          ? (findActiveIndex - 1 + findMatches.length) % findMatches.length
          : (findActiveIndex + 1) % findMatches.length
        findNavigatedRef.current = true
        setFindActiveIndex(next)
        setFindScrollNonce((n) => n + 1)
        console.info('[glyph find] ctrl+g advance', {
          dir: e.shiftKey ? 'prev' : 'next',
          next,
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [findOpen, findMatches, findActiveIndex, activeUid, messages.length])

  // Switching tabs clears search state. The user opened find on tab A;
  // jumping to tab B should not carry highlights from A's messages.
  useEffect(() => {
    if (!findOpen) return
    console.info('[glyph find] tab switch clears find', { activeUid })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: clears in-session find state on tab switch; gated by `!findOpen` early return so it only fires when there's something to clear.
    setFindOpen(false)
    setFindQuery('')
    setFindMatches([])
    setFindActiveIndex(0)
    setFindStatus('no-query')
    setFindError(null)
    setFindPeekOpen(false)
    findSavedScrollTopRef.current = null
    findNavigatedRef.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUid])

  // Group matches by messageId for cheap per-bubble prop lookup during
  // render. Recomputed only when the match list itself changes.
  const findHighlightsByMessage = useMemo(
    () => groupMatchesByMessage(findMatches),
    [findMatches]
  )

  // The single active match across the whole session, or null when
  // there are no results. Passed to every bubble so each can decide
  // whether one of its marks is the active one.
  const findActiveMatch = useMemo<FindMatch | null>(
    () =>
      findMatches.length > 0 && findActiveIndex < findMatches.length
        ? findMatches[findActiveIndex]
        : null,
    [findMatches, findActiveIndex]
  )

  // Handlers wired into FindBar.
  const handleFindAdvance = useCallback(
    (dir: 'next' | 'prev') => {
      if (findMatches.length === 0) return
      const next =
        dir === 'next'
          ? (findActiveIndex + 1) % findMatches.length
          : (findActiveIndex - 1 + findMatches.length) % findMatches.length
      findNavigatedRef.current = true
      setFindActiveIndex(next)
      setFindScrollNonce((n) => n + 1)
      console.info('[glyph find] advance', { dir, next, total: findMatches.length })
    },
    [findMatches, findActiveIndex]
  )

  const handleFindJumpTo = useCallback(
    (globalIndex: number) => {
      if (globalIndex < 0 || globalIndex >= findMatches.length) return
      findNavigatedRef.current = true
      setFindActiveIndex(globalIndex)
      setFindScrollNonce((n) => n + 1)
      console.info('[glyph find] peek jump', { index: globalIndex })
    },
    [findMatches]
  )

  const handleFindClose = useCallback(() => {
    const hadResults = findMatches.length > 0
    const restored =
      !findNavigatedRef.current && findSavedScrollTopRef.current != null
    console.info('[glyph find] close', {
      hadResults,
      restoredScrollTop: restored ? findSavedScrollTopRef.current : null,
    })
    if (restored && scrollRef.current && findSavedScrollTopRef.current != null) {
      // Restore in next frame so React unmounts the bar first (which
      // changes scrollHeight slightly when the bar's height vanishes).
      const savedTop = findSavedScrollTopRef.current
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = savedTop
      })
    }
    setFindOpen(false)
    setFindPeekOpen(false)
    findSavedScrollTopRef.current = null
    findNavigatedRef.current = false
  }, [findMatches, scrollRef])

  return {
    findOpen,
    findQuery,
    findOpts,
    findMatches,
    findActiveIndex,
    findStatus,
    findError,
    findDurationMs,
    findPeekOpen,
    findPattern,
    findHighlightsByMessage,
    findActiveMatch,
    setFindOpen,
    setFindQuery,
    setFindOpts,
    setFindPeekOpen,
    findSavedScrollTopRef,
    findNavigatedRef,
    handleFindAdvance,
    handleFindJumpTo,
    handleFindClose,
  }
}
