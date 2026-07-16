// Type-only sibling of MarkdownReader.tsx. Separated so the component
// file can export the React component without falling foul of the
// `react-refresh/only-export-components` rule (Fast Refresh requires
// component-only modules to stay re-mountable on hot-reload).
//
// _plans/2026-05-27-md-reader-overlay.md.

export type MdReaderFontSize = 'small' | 'medium' | 'large'
export type MdReaderColumnWidth = 'narrow' | 'medium' | 'wide'

// On-disk / wire shape. All fields optional so older saved settings
// files merge forward — same convention as the rest of the chat
// sub-settings (timestamps, todos, hide). Reads default through
// `resolveMarkdownReaderConfig` in App.tsx.
export interface ChatMarkdownReaderSettings {
  enabled?: boolean
  plainText?: boolean
  extensions?: readonly string[]
  fontSize?: MdReaderFontSize
  columnWidth?: MdReaderColumnWidth
  maxFileSizeMB?: number
}

// Resolved shape — every field defaulted. This is what the assistant
// body's overrides and the reader modal actually consume. Producer:
// resolveMarkdownReaderConfig (App.tsx).
export interface ResolvedMarkdownReaderConfig {
  enabled: boolean
  plainText: boolean
  extensions: readonly string[]
  fontSize: MdReaderFontSize
  columnWidth: MdReaderColumnWidth
  maxFileSizeMB: number
}

export const DEFAULT_MARKDOWN_READER: ResolvedMarkdownReaderConfig = {
  enabled: true,
  plainText: true,
  extensions: ['md', 'txt', 'log'],
  fontSize: 'medium',
  columnWidth: 'medium',
  maxFileSizeMB: 5,
}
