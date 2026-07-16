// Attachment preview lightbox.
//
// _plans/2026-05-26-attachment-preview.md.
//
// Renders a full-window modal for image/video attachments — click a
// chip in a user bubble or in the pending row, get this. Non-media
// kinds bypass the lightbox entirely and go to the OS default app via
// `open_with_default_app` (the existing Tauri command shared with the
// file viewer's binary fallback).
//
// The component is rendered once at App level inside a context
// provider; any AttachmentChip in the tree calls
// `useContext(AttachmentLightboxContext).open(attachments, index)` to
// pop the modal. This avoids prop-drilling through bubbles and keeps
// the post-2026-05-26 selection-preservation contract intact (the
// chip doesn't take a fresh callback identity from its parent every
// render).
//
// Observability — every meaningful event logs `[glyph attachment …]`
// per rule #14. Pair these with the existing Rust `[attachment]`
// logs for end-to-end debugging.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import type { AttachmentLightboxItem } from './AttachmentLightbox.context'

// Durable src for the media stage. `previewUrl` is a transient blob:
// URL — stripped from messages on disk round-trip (fromPersisted) and
// revoked when the composer unmounts — so any image opened from a
// past bubble after a reload has no previewUrl. The on-disk path,
// however, is permanent and lives inside the asset-protocol scope
// ($APPLOCALDATA/**, see tauri.conf.json), so convertFileSrc(path)
// is a safe always-available fallback. We prefer previewUrl when it
// IS present to avoid a needless asset:// fetch for freshly-pasted
// images already in-memory as blobs.
function resolveMediaSrc(item: AttachmentLightboxItem): string {
  if (item.previewUrl) return item.previewUrl
  return convertFileSrc(item.path)
}

// ───────────────────────── component ─────────────────────────

export function AttachmentLightbox({
  attachments,
  initialIndex,
  onClose,
}: {
  attachments: AttachmentLightboxItem[]
  initialIndex: number
  onClose: () => void
}) {
  const { t } = useTranslation('chat')

  // Filter to previewable kinds. The lightbox is media-only by design
  // (Q1 alignment) — non-image/video should never reach here, but if
  // a caller passes a mixed list we skip silently to keep nav clean.
  const items = attachments.filter(
    (a) => a.kind === 'image' || a.kind === 'video',
  )
  // Resolve start index in the FILTERED list. If the caller's initial
  // pick was a non-media item, fall back to 0.
  const startUid = attachments[initialIndex]?.uid
  const startInFiltered = items.findIndex((a) => a.uid === startUid)
  const [index, setIndex] = useState(
    startInFiltered >= 0 ? startInFiltered : 0,
  )
  const current = items[index]
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)

  // Focus the close button on mount so the focus ring lands somewhere
  // sensible — gives keyboard users an obvious "Esc/Enter to close"
  // affordance and starts the focus trap from a known anchor.
  useEffect(() => {
    closeBtnRef.current?.focus()
  }, [])

  // Keyboard: Esc closes, ←/→ navigate among media items. Arrow keys
  // are VISUAL (follow the document direction) — in LTR, ← goes to
  // the previous item (which is rendered on the left); in RTL, ← goes
  // to the NEXT item (since the previous item is rendered on the
  // right). The prev/next buttons themselves use `start-4` / `end-4`
  // so they swap visual sides automatically, and the keyboard hint
  // labels (i18n) match what the user actually presses in their
  // locale. This matches VS Code's lightbox behavior.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        console.info('[glyph attachment lightbox close]', { reason: 'esc' })
        onClose()
        return
      }
      if (items.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const isRtl =
          typeof document !== 'undefined' && document.documentElement.dir === 'rtl'
        const wantsPrev = isRtl ? e.key === 'ArrowRight' : e.key === 'ArrowLeft'
        setIndex((i) => {
          const next = wantsPrev
            ? (i - 1 + items.length) % items.length
            : (i + 1) % items.length
          console.info('[glyph attachment lightbox nav]', {
            from: i,
            to: next,
            reason: wantsPrev ? 'key-prev' : 'key-next',
            rtl: isRtl,
          })
          return next
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [items.length, onClose])

  const goPrev = useCallback(() => {
    setIndex((i) => {
      const next = (i - 1 + items.length) % items.length
      console.info('[glyph attachment lightbox nav]', {
        from: i,
        to: next,
        reason: 'button',
      })
      return next
    })
  }, [items.length])
  const goNext = useCallback(() => {
    setIndex((i) => {
      const next = (i + 1) % items.length
      console.info('[glyph attachment lightbox nav]', {
        from: i,
        to: next,
        reason: 'button',
      })
      return next
    })
  }, [items.length])

  const openExternal = useCallback((path: string) => {
    console.info('[glyph attachment external open]', { path, from: 'lightbox' })
    invoke('open_with_default_app', { path }).catch((err) => {
      console.error('[glyph attachment external open] failed', {
        path,
        error: String(err),
      })
    })
  }, [])

  // Defensive: if filtering removed every item, render nothing rather
  // than a broken modal. Shouldn't happen given the chip's onClick
  // routes non-media via open_with_default_app, but cheap insurance.
  if (!current) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('attachmentLightbox.dialogLabel')}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
      onClick={(e) => {
        // Backdrop click closes. Click on the media (or any descendant
        // that stopPropagation'd) does not.
        if (e.target === e.currentTarget) {
          console.info('[glyph attachment lightbox close]', { reason: 'backdrop' })
          onClose()
        }
      }}
    >
      {/* Top bar — file metadata on the start side, controls on the
          end side. Stays clickable; the surrounding span only forwards
          pointer events to its own children. */}
      <div
        dir="ltr"
        className="absolute top-0 inset-x-0 px-4 py-3 flex items-center justify-between text-white pointer-events-none"
      >
        <div className="min-w-0 max-w-[60%] pointer-events-auto">
          <div
            className="text-sm font-mono truncate"
            title={current.name}
          >
            {current.name}
          </div>
          <div
            className="text-[11px] font-mono opacity-70 truncate"
            title={current.path}
          >
            {current.path}
          </div>
        </div>
        <div className="flex items-center gap-2 pointer-events-auto">
          {items.length > 1 && (
            <span className="text-xs font-mono opacity-80 select-none">
              {index + 1} / {items.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => openExternal(current.path)}
            title={t('attachmentLightbox.openExternal')}
            aria-label={t('attachmentLightbox.openExternal')}
            className="rounded-md border border-white/30 px-2 py-1 text-xs hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            ⬈
          </button>
          <button
            type="button"
            ref={closeBtnRef}
            onClick={() => {
              console.info('[glyph attachment lightbox close]', { reason: 'button' })
              onClose()
            }}
            title={t('attachmentLightbox.closeTitle')}
            aria-label={t('attachmentLightbox.closeAria')}
            className="rounded-md border border-white/30 px-2 py-1 text-base leading-none hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            ×
          </button>
        </div>
      </div>

      {/* Media stage. stopPropagation so clicks on the media itself
          don't trigger the backdrop close. Video controls work
          normally inside this wrapper. */}
      <div
        className="max-h-[90vh] max-w-[90vw] flex items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        {current.kind === 'image' ? (
          <img
            src={resolveMediaSrc(current)}
            alt={current.name}
            className="max-h-[90vh] max-w-[90vw] object-contain rounded shadow-2xl"
            draggable={false}
            onError={() =>
              console.warn('[glyph attachment lightbox] image load failed', {
                path: current.path,
                hadPreviewUrl: Boolean(current.previewUrl),
              })
            }
          />
        ) : current.kind === 'video' ? (
          <video
            src={resolveMediaSrc(current)}
            controls
            preload="metadata"
            className="max-h-[90vh] max-w-[90vw] rounded shadow-2xl bg-black"
            onError={() =>
              console.warn('[glyph attachment lightbox] video load failed', {
                path: current.path,
                hadPreviewUrl: Boolean(current.previewUrl),
              })
            }
          />
        ) : (
          // Defensive fallback — non-media kind reached the lightbox
          // (shouldn't happen given the chip routes non-media via
          // open_with_default_app). Offer the OS default app so the
          // user isn't dead-ended.
          <div className="bg-surface-0 text-fg-1 rounded-xl px-6 py-8 flex flex-col items-center gap-3 max-w-md">
            <div className="text-sm text-center">
              {t('attachmentLightbox.previewFailed')}
            </div>
            <button
              type="button"
              onClick={() => openExternal(current.path)}
              className="rounded bg-blue-600 text-white px-3 py-1.5 text-sm hover:bg-blue-700"
            >
              {t('attachmentLightbox.openExternal')}
            </button>
          </div>
        )}
      </div>

      {/* Nav arrows — only visible when there's more than one media
          item to step through. Positioned with `start-4` / `end-4` so
          they swap visually in RTL chrome (the modal itself is
          dir="ltr" but the arrows respect the document direction). */}
      {items.length > 1 && (
        <>
          <button
            type="button"
            onClick={goPrev}
            title={t('attachmentLightbox.prev')}
            aria-label={t('attachmentLightbox.prev')}
            className="absolute start-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white text-xl flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={goNext}
            title={t('attachmentLightbox.next')}
            aria-label={t('attachmentLightbox.next')}
            className="absolute end-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white text-xl flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-amber-300"
          >
            ›
          </button>
        </>
      )}
    </div>
  )
}
