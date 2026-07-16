// VS Code-style sticky prompt header at the top of the chat scroll.
// Shows the user prompt whose response is currently in view; swaps as
// the user scrolls between turns; hides when the active prompt's own
// bubble is visible.
//
// _plans/2026-05-29-sticky-prompt-header.md.
//
// Active-prompt tracking is hybrid so the header survives the
// in-progress chat virtualization work (_plans/2026-05-30-chat-
// virtualization.md):
//
//   - DOM/scroll-based pass (today's path): every user bubble is
//     mounted, so we measure each one's offsetTop+offsetHeight against
//     the scroll container's scrollTop. The most recent past-the-top
//     bubble wins.
//
//   - Index-based fallback (Virtuoso path): when the caller supplies
//     `firstRenderedIndex` from Virtuoso's rangeChanged, any user
//     prompt whose chat-item index is BELOW that floor is treated as
//     "above the viewport" even if its DOM node was unmounted. Without
//     this, Virtuoso-evicted bubbles would silently fall out of the
//     active-prompt search and the header would freeze on a stale
//     prompt or disappear.
//
// Single rAF-coalesced scroll handler — no IntersectionObserver per
// bubble, no per-frame setState churn.
//
// Click on the header jumps to the prompt bubble (parent supplies
// the scroll-and-highlight handler — it owns the Virtuoso ref).
// Click on an attachment opens the lightbox (image/video) or the
// system default app (other file types) — mirrors the existing
// AttachmentChip behavior in UserBubble.
//
// detectDir is intentionally duplicated from App.tsx — same pattern as
// FindBar, MarkdownReader, QueueInspector, LiveActivityPill.

import { useEffect, useRef, useState } from 'react'
import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'

import type { Attachment, ChatMessage } from '../App'
import { useAttachmentLightbox } from './AttachmentLightbox.context'

function detectDir(text: string): 'rtl' | 'ltr' {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x0590 && code <= 0x05ff) ||
      (code >= 0x0600 && code <= 0x06ff)
    ) {
      return 'rtl'
    }
  }
  return 'ltr'
}

export interface UseActiveUserPromptOptions {
  // Live ref to the first chat-item index Virtuoso is currently
  // rendering. The compute closure reads `.current` at fire time, so
  // changes to Virtuoso's range don't have to trigger a React render
  // to be picked up. Was a plain number before — see App.tsx's
  // firstRenderedIndexRef comment for the rangeChanged feedback loop
  // that motivated the switch. Optional so the hook still works
  // pre-virtualization (the scrollTop measurement path is the
  // fallback when the ref is omitted or its current value is the
  // MAX_SAFE_INTEGER sentinel).
  firstRenderedIndexRef?: React.RefObject<number>
  // Map from message id to chat-item index. Required when
  // `firstRenderedIndexRef` is provided; ignored otherwise. Lives in
  // the parent because it already builds chatItems / msgIdToIndex
  // for the Virtuoso integration.
  msgIdToIndex?: ReadonlyMap<string, number>
}

// Resolve the latest user prompt whose bubble has scrolled above the
// chat viewport's top edge. Returns null when no prompt has scrolled
// past (header hidden).
//
// eslint-disable-next-line react-refresh/only-export-components -- justified: the hook is tightly coupled to this component (same active-prompt protocol, single chat-only use case). The fast-refresh edge the rule guards against doesn't apply because a hook change already invalidates the component below.
export function useActiveUserPrompt(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  paneUid: string | undefined,
  messages: ReadonlyArray<ChatMessage>,
  options: UseActiveUserPromptOptions = {},
): ChatMessage | null {
  const { firstRenderedIndexRef, msgIdToIndex } = options

  // Resolution is split into "what scroll-state suggests" (tracked
  // here as activeId) and the actual lookup into the live messages
  // array on render. A stale activeId pointing at a removed message
  // naturally resolves to null without an explicit cleanup setState
  // — keeps the scroll effect free of the set-state-in-effect lint
  // rule.
  const [activeId, setActiveId] = useState<string | null>(null)

  // The scroll listener stays mounted across messages / index updates
  // — we don't want to rebuild it on every stream tick. Latest props
  // are reached via a compute closure that we refresh inside a
  // useEffect (updating refs during render trips react-hooks/refs).
  const computeRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    computeRef.current = () => {
      const root = scrollRef.current
      if (!root) return
      // Viewport-relative coordinates: works regardless of which
      // ancestor is positioned. Using node.offsetTop instead breaks
      // here because the chat-list ancestors aren't `position:
      // relative`, so offsetTop bubbles up to whatever IS positioned
      // (often the body) and the value isn't comparable to the
      // scroll container's scrollTop.
      const rootRect = root.getBoundingClientRect()
      // Live read from the ref each compute pass — the value is set
      // by Virtuoso's rangeChanged without triggering React, so we
      // can't depend on it in this effect's dep array.
      const firstRenderedIndex =
        firstRenderedIndexRef?.current ?? Number.MAX_SAFE_INTEGER

      let latest: string | null = null
      for (const m of messages) {
        if (m.role !== 'user' || m.pending) continue

        // Virtuoso-aware fast path: if the prompt sits at a chat-item
        // index that's been evicted from the rendered range, it's
        // unambiguously above the viewport.
        if (
          firstRenderedIndex !== Number.MAX_SAFE_INTEGER &&
          msgIdToIndex !== undefined
        ) {
          const idx = msgIdToIndex.get(m.id)
          if (idx !== undefined && idx < firstRenderedIndex) {
            latest = m.id
            continue
          }
        }

        // Default path: the bubble's bottom edge is at or above the
        // scroll container's top edge. Missing node = either Virtuoso
        // unmounted it (handled above when the Virtuoso ref is
        // provided) or it hasn't been rendered yet (below viewport)
        // — neither counts as "above."
        const node = root.querySelector(
          `[data-message-id="${m.id}"]`,
        ) as HTMLElement | null
        if (!node) continue
        const nodeRect = node.getBoundingClientRect()
        if (nodeRect.bottom <= rootRect.top) {
          latest = m.id
        }
      }

      setActiveId((prev) => (prev === latest ? prev : latest))
    }
  }, [scrollRef, messages, firstRenderedIndexRef, msgIdToIndex])

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return

    let rafId = 0
    let pending = false

    const schedule = () => {
      if (pending) return
      pending = true
      rafId = window.requestAnimationFrame(() => {
        pending = false
        rafId = 0
        computeRef.current?.()
      })
    }

    // Initial compute so the header appears correctly if the pane
    // re-mounts at a scrolled position.
    schedule()

    root.addEventListener('scroll', schedule, { passive: true })
    // Resize / layout shifts can change which prompt is past the top
    // without firing a scroll event — react to those too.
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    resizeObserver?.observe(root)

    return () => {
      root.removeEventListener('scroll', schedule)
      resizeObserver?.disconnect()
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [scrollRef, paneUid])

  // Log only on activation changes, never per-render or per-scroll
  // event. Keeps the console clean during fast scroll.
  const lastLoggedId = useRef<string | null>(null)
  useEffect(() => {
    if (activeId === lastLoggedId.current) return
    lastLoggedId.current = activeId
    const active = activeId
      ? messages.find((m) => m.id === activeId) ?? null
      : null
    console.info('[glyph sticky-prompt activate]', {
      paneUid,
      msgId: activeId,
      textPrefix: active ? (active.text ?? '').slice(0, 40) : null,
    })
  }, [activeId, paneUid, messages])

  if (activeId == null) return null
  return messages.find((m) => m.id === activeId) ?? null
}

// One attachment chip in the sticky header. Mirrors the click
// behavior of the canonical AttachmentChip in UserBubble: image/video
// open the lightbox (carousel of the prompt's attachments), other
// files open with the system default app via the Tauri backend.
function AttachmentChip({
  attachment,
  siblings,
}: {
  attachment: Attachment
  siblings: Attachment[]
}) {
  const lightbox = useAttachmentLightbox()
  const isMedia = attachment.kind === 'image' || attachment.kind === 'video'
  const nameDir = detectDir(attachment.name)

  const handleOpen = (e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation()
    console.info('[glyph sticky-prompt attachment click]', {
      uid: attachment.uid,
      kind: attachment.kind,
      isMedia,
    })
    if (isMedia) {
      const idx = Math.max(0, siblings.findIndex((a) => a.uid === attachment.uid))
      lightbox.open(siblings, idx)
    } else {
      invoke('open_with_default_app', { path: attachment.path }).catch((err) => {
        console.error('[glyph sticky-prompt attachment open] failed', {
          path: attachment.path,
          error: String(err),
        })
      })
    }
  }

  // Thumb source: prefer the in-memory blob URL when present, else
  // fall back to convertFileSrc(path). Mirror of UserBubble's chip.
  const renderThumb = () => {
    if (attachment.kind === 'image') {
      const src = attachment.previewUrl ?? convertFileSrc(attachment.path)
      return (
        <img
          src={src}
          alt=""
          aria-hidden
          className="w-5 h-5 rounded object-cover flex-shrink-0"
          draggable={false}
        />
      )
    }
    if (attachment.kind === 'video') {
      const src = attachment.previewUrl ?? convertFileSrc(attachment.path)
      return (
        <video
          src={src}
          preload="metadata"
          muted
          aria-hidden
          className="w-5 h-5 rounded object-cover flex-shrink-0 bg-black"
        />
      )
    }
    return (
      <span aria-hidden className="text-fg-3 text-xs flex-shrink-0">
        📎
      </span>
    )
  }

  return (
    <span
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleOpen(e)
        }
      }}
      title={attachment.path}
      className="inline-flex items-center gap-1.5 max-w-[160px] px-2 py-1 rounded-md border border-default bg-surface-0 hover:border-accent hover:bg-surface-2 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      {renderThumb()}
      <span
        dir={nameDir}
        className="truncate text-xs text-fg-2 min-w-0 font-mono"
      >
        {attachment.name}
      </span>
    </span>
  )
}

export interface StickyPromptHeaderProps {
  prompt: ChatMessage | null
  paneUid: string
  onJump: (msgId: string) => void
}

const MAX_VISIBLE_ATTACHMENTS = 3

export function StickyPromptHeader({ prompt, paneUid, onJump }: StickyPromptHeaderProps) {
  const { t } = useTranslation('chat')
  if (!prompt) return null

  const text = prompt.text ?? ''
  const textDir = detectDir(text)
  const attachments = prompt.attachments ?? []
  const visibleAttachments = attachments.slice(0, MAX_VISIBLE_ATTACHMENTS)
  const overflowCount = Math.max(0, attachments.length - MAX_VISIBLE_ATTACHMENTS)

  const handleRowClick = () => {
    const found =
      typeof document !== 'undefined' &&
      document.querySelector(`[data-message-id="${prompt.id}"]`) !== null
    console.info('[glyph sticky-prompt click]', { paneUid, msgId: prompt.id, found })
    onJump(prompt.id)
  }

  return (
    // Outer wrapper: sticky positioning + visual elevation. -mx-6 px-6
    // reaches across the chat-list's horizontal padding so the header
    // spans the full scroll viewport width. The accent-colored bottom
    // border + drop shadow set it apart from the chat content
    // underneath; backdrop-blur keeps the bubbles behind it readable
    // but obviously demoted.
    <div
      className="sticky top-0 z-20 -mx-6 mb-3 bg-surface-1/95 backdrop-blur-xl border-b-2 border-accent shadow-[0_4px_12px_-4px_rgba(0,0,0,0.15)]"
      data-testid="sticky-prompt-header"
    >
      {/* Inner row: max-w matches the chat list's own max-w-5xl so
          the header content aligns with the bubble column underneath.
          Click target is the inner div so the accent strip + padding
          render cleanly and only the content area shows the pointer
          cursor on hover. */}
      <div
        role="button"
        tabIndex={0}
        onClick={handleRowClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            handleRowClick()
          }
        }}
        title={String(t('stickyPromptHeader.jumpHint' as never))}
        aria-label={String(t('stickyPromptHeader.ariaLabel' as never))}
        className="max-w-5xl mx-auto px-6 py-3 flex items-center gap-3 cursor-pointer hover:bg-accent/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
      >
        {/* Small "currently replying to" label + glyph. Eye reads
            the label first, then the prompt. Label is hidden on
            narrow widths to keep the row single-line. */}
        <div className="flex items-center gap-1.5 flex-shrink-0 text-fg-3">
          <span
            aria-hidden
            className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-accent/15 text-accent text-[10px] font-bold"
          >
            ↩
          </span>
          <span className="text-[11px] uppercase tracking-wider font-semibold hidden md:inline">
            {String(t('stickyPromptHeader.ariaLabel' as never))}
          </span>
        </div>

        {/* The prompt itself — primary content, biggest and bolded. */}
        <span
          dir={textDir}
          className="flex-1 min-w-0 truncate text-sm text-fg-1 font-medium"
        >
          {text}
        </span>

        {/* Attachment chips. Each is independently clickable (image/
            video → lightbox, other → open with default app). The
            handler stops propagation so clicking a chip doesn't also
            jump to the prompt. */}
        {visibleAttachments.length > 0 && (
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {visibleAttachments.map((a) => (
              <AttachmentChip key={a.uid} attachment={a} siblings={attachments} />
            ))}
            {overflowCount > 0 && (
              <span
                className="px-2 py-1 rounded-md border border-default bg-surface-0 text-xs text-fg-2 font-medium"
                title={attachments
                  .slice(MAX_VISIBLE_ATTACHMENTS)
                  .map((a) => a.name)
                  .join('\n')}
              >
                {String(
                  t('stickyPromptHeader.attachmentsMore' as never, { count: overflowCount }),
                )}
              </span>
            )}
          </div>
        )}

        {/* Jump glyph at the trailing edge — subtle affordance for
            the click-to-jump action. */}
        <span
          aria-hidden
          className="flex-shrink-0 text-fg-3 text-sm"
          title={String(t('stickyPromptHeader.jumpHint' as never))}
        >
          ↑
        </span>
      </div>
    </div>
  )
}
