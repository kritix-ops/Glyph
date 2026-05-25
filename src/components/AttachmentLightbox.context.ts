// Context + hook for the attachment lightbox. Split out from
// AttachmentLightbox.tsx so the component file only exports a
// component (Vite Fast Refresh requirement —
// `react-refresh/only-export-components`).
//
// _plans/2026-05-26-attachment-preview.md.

import { createContext, useContext } from 'react'

export interface AttachmentLightboxItem {
  uid: string
  path: string
  name: string
  kind: 'image' | 'video' | 'file'
  previewUrl?: string
}

export interface AttachmentLightboxContextValue {
  open: (attachments: AttachmentLightboxItem[], initialIndex: number) => void
}

// Default = no-op so calling `open` outside the provider is safe
// (renders no lightbox, logs a hint). Tests / preview snippets that
// render a chip without the provider don't crash.
export const AttachmentLightboxContext = createContext<AttachmentLightboxContextValue>({
  open: () => {
    if (typeof console !== 'undefined') {
      console.warn(
        '[glyph attachment lightbox] open() called outside AttachmentLightboxContext.Provider',
      )
    }
  },
})

// Convenience hook for chips.
export function useAttachmentLightbox(): AttachmentLightboxContextValue {
  return useContext(AttachmentLightboxContext)
}
