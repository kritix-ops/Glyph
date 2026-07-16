// In-app markdown reader overlay.
//
// _plans/2026-05-27-md-reader-overlay.md.
//
// Renders a full-window modal that fetches and shows a .md / .txt /
// .log file when the user clicks a file mention in chat. Built on
// the same modal scaffolding as AttachmentLightbox (Esc closes,
// backdrop click closes, focus close button on mount, role=dialog
// aria-modal=true) so keyboard / a11y behavior matches.
//
// The component holds its own open state and registers a module-level
// dispatcher (MarkdownReader.context) when it mounts. The chat body's
// `a` and `code` component overrides call openMdReader(rawPath, source)
// directly — no callback prop, no context dependency on the memoized
// markdown body (preserves the selection-preservation contract in
// App.tsx around line 4214).
//
// Observability: every meaningful event logs `[md-reader …]` per
// rule #14 / plan §9.
//
// detectDir / extractText are intentionally duplicated from App.tsx —
// the same duplication exists in FindBar.tsx ("keep in sync"). When
// you change one, change all three.

import {
  cloneElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { invoke } from '@tauri-apps/api/core'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  setMdReaderDispatch,
  openMdReader,
  type MdReaderDispatch,
  type MdReaderSource,
} from './MarkdownReader.context'
import {
  remarkLinkifyFilePaths,
  GLYPH_FILE_SCHEME,
} from '../remarkLinkifyFilePaths'
import {
  type ResolvedMarkdownReaderConfig,
  type MdReaderFontSize,
  type MdReaderColumnWidth,
} from './MarkdownReader.types'

const FONT_SIZE_PX: Record<MdReaderFontSize, number> = {
  small: 14,
  medium: 15,
  large: 17,
}
const COLUMN_WIDTH_PX: Record<MdReaderColumnWidth, number> = {
  narrow: 560,
  medium: 720,
  wide: 920,
}

// ─────────────────────────── helpers ───────────────────────────

// First Hebrew/Arabic char wins; matches App.tsx detectDir exactly.
function detectDir(text: string): 'rtl' | 'ltr' {
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if ((code >= 0x0590 && code <= 0x05ff) || (code >= 0x0600 && code <= 0x06ff)) return 'rtl'
  }
  return 'ltr'
}

function extractText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (typeof node === 'object' && 'props' in node) {
    return extractText((node as { props: { children?: ReactNode } }).props.children)
  }
  return ''
}

// Split React children into lines, preserving inline elements (find-mark
// spans, etc.). Text nodes are split at "\n"; elements with inner
// newlines are unwrapped (so ReactMarkdown's <code className="language-…">
// wrapper around a fenced block is dropped); elements without newlines
// stay whole in the line they belong to.
//
// Mirrors splitChildrenIntoLines in App.tsx — duplicated for the same
// reason detectDir / extractText are duplicated here (keep in sync).
function splitChildrenIntoLines(children: ReactNode): ReactNode[][] {
  const lines: ReactNode[][] = [[]]
  let keyCounter = 0
  const visit = (node: ReactNode): void => {
    if (node == null || typeof node === 'boolean') return
    if (typeof node === 'string' || typeof node === 'number') {
      const text = String(node)
      const parts = text.split('\n')
      for (let i = 0; i < parts.length; i++) {
        if (i > 0) lines.push([])
        if (parts[i].length > 0) lines[lines.length - 1].push(parts[i])
      }
      return
    }
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (typeof node === 'object' && 'props' in node) {
      const elem = node as { props: { children?: ReactNode } }
      const inner = elem.props.children
      if (extractText(inner).includes('\n')) {
        visit(inner)
      } else {
        const reactElem = node as ReactElement
        lines[lines.length - 1].push(
          cloneElement(reactElem, { key: `md-line-${keyCounter++}` }),
        )
      }
    }
  }
  visit(children)
  return lines
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function extOf(path: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(path)
  return m ? m[1].toLowerCase() : ''
}

// Resolve a path mention to an absolute path. Strategy returned for
// observability — the dispatcher logs which branch fired so a
// "no workspace, can't resolve" scenario is debuggable from the
// console alone.
//
// Separator handling: Windows std::fs nominally accepts mixed
// `C:\foo\bar/baz` paths but it's fragile in edge cases (spaces in
// path components, certain Win32 normalization layers). We normalize
// the resolved path to the cwd's native separator style — backslash
// on Windows (drive-letter prefix), forward slash on POSIX. This made
// the diff between "C:\Projects\World cup\_plans\file.md" (works) and
// "C:\Projects\World cup/_plans/file.md" (intermittently fails on a
// cwd with a space) go away.
type ResolveStrategy = 'absolute' | 'home' | 'cwd' | 'no-cwd' | 'empty'
function nativeSep(cwd: string): '\\' | '/' {
  return /^[A-Za-z]:/.test(cwd) ? '\\' : '/'
}
function normalizeToSep(p: string, sep: '\\' | '/'): string {
  return sep === '\\' ? p.replace(/\//g, '\\') : p.replace(/\\/g, '/')
}
function resolvePath(
  input: string,
  workspaceCwd: string | null,
): { resolved: string | null; strategy: ResolveStrategy } {
  const trimmed = input.trim()
  if (!trimmed) return { resolved: null, strategy: 'empty' }
  // Windows drive (`C:\…` or `C:/…`): normalize to backslashes.
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return { resolved: normalizeToSep(trimmed, '\\'), strategy: 'absolute' }
  }
  // POSIX absolute: keep as-is.
  if (trimmed.startsWith('/')) return { resolved: trimmed, strategy: 'absolute' }
  // Home — we don't expand here; Rust side gets the raw string. If it
  // fails it surfaces as "not found", which is honest. Worth a follow-up
  // to expand via tauri::path::home_dir later.
  if (trimmed.startsWith('~')) return { resolved: trimmed, strategy: 'home' }
  // Relative — needs a workspace cwd
  if (!workspaceCwd) return { resolved: null, strategy: 'no-cwd' }
  const sep = nativeSep(workspaceCwd)
  const cwd = workspaceCwd.replace(/[\\/]+$/, '')
  // Strip leading ./ or .\ from the relative path. Then normalize all
  // its separators to match the cwd. Result has consistent separators
  // end-to-end (no mixed-style segments).
  const stripped = trimmed.replace(/^\.[\\/]/, '')
  const normalizedRel = normalizeToSep(stripped, sep)
  return { resolved: `${cwd}${sep}${normalizedRel}`, strategy: 'cwd' }
}

// ─────────────────────────── reader bodies ───────────────────────────

function PlainTextBody({
  text,
  fontSizePx,
}: {
  text: string
  fontSizePx: number
}) {
  const lines = useMemo(() => text.split(/\r?\n/), [text])
  return (
    <div
      className="font-mono leading-relaxed"
      style={{ fontSize: `${fontSizePx - 1}px` }}
    >
      {lines.map((line, i) => {
        const dir = detectDir(line)
        return (
          <div
            key={i}
            dir={dir}
            className="whitespace-pre-wrap break-words"
            style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
          >
            {line || ' '}
          </div>
        )
      })}
    </div>
  )
}

function MarkdownBody({
  text,
  fontSizePx,
  linkifySettings,
}: {
  text: string
  fontSizePx: number
  linkifySettings: ResolvedMarkdownReaderConfig
}) {
  const remarkPlugins = useMemo(
    () => [
      remarkGfm,
      remarkLinkifyFilePaths({
        enabled: linkifySettings.enabled,
        plainText: linkifySettings.plainText,
        extensions: linkifySettings.extensions,
      }),
    ],
    [
      linkifySettings.enabled,
      linkifySettings.plainText,
      linkifySettings.extensions,
    ],
  )
  return (
    <div style={{ fontSize: `${fontSizePx}px` }}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        components={{
          p: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <p
                dir={dir}
                className="my-3 first:mt-0 last:mb-0 leading-relaxed"
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </p>
            )
          },
          h1: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <h1
                dir={dir}
                className="text-2xl font-semibold mt-6 mb-3 first:mt-0"
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </h1>
            )
          },
          h2: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <h2
                dir={dir}
                className="text-xl font-semibold mt-5 mb-2"
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </h2>
            )
          },
          h3: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <h3
                dir={dir}
                className="text-lg font-semibold mt-4 mb-2"
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </h3>
            )
          },
          ul: ({ children }) => (
            <ul className="my-3 list-disc ms-6 space-y-1.5">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="my-3 list-decimal ms-6 space-y-1.5">{children}</ol>
          ),
          li: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <li
                dir={dir}
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </li>
            )
          },
          blockquote: ({ children }) => {
            const dir = detectDir(extractText(children))
            return (
              <blockquote
                dir={dir}
                className="my-3 border-s-4 border-strong ps-4 text-fg-1 italic"
                style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}
              >
                {children}
              </blockquote>
            )
          },
          // Fenced code blocks. Per-line Hebrew-bias dir detection so
          // ```…``` blocks holding Hebrew prose render RTL line-by-line
          // (instead of overflowing horizontally with the start of each
          // sentence clipped). Pure-Latin lines (actual code) carry no
          // RTL codepoints and stay LTR. Mirrors CodeBlockWithCopy in
          // App.tsx so .md files opened in the reader and chat-bubble
          // code blocks behave identically.
          pre: ({ children }) => {
            const lineGroups = splitChildrenIntoLines(children)
            return (
              <pre className="my-3 overflow-x-auto rounded-md bg-surface-2 p-3 text-[13px] font-mono">
                {lineGroups.map((nodes, i) => {
                  const lineDir = detectDir(extractText(nodes))
                  return (
                    <div
                      key={i}
                      dir={lineDir}
                      className="whitespace-pre-wrap break-words"
                      style={{
                        textAlign: lineDir === 'rtl' ? 'right' : 'left',
                      }}
                    >
                      {nodes.length === 0 ? ' ' : nodes}
                    </div>
                  )
                })}
              </pre>
            )
          },
          code: ({ className, children }) => {
            const isFenced = className?.startsWith('language-') ?? false
            if (isFenced) {
              return (
                <code className={className} dir="ltr">
                  {children}
                </code>
              )
            }
            // Inline code: if the content is path-shaped, render as a
            // link button so paths-in-reader are also clickable. Reuses
            // the same dispatcher.
            const raw = extractText(children).trim()
            const isPath =
              raw.length > 0 &&
              linkifySettings.enabled &&
              looksLikePathToken(raw, linkifySettings.extensions)
            if (isPath) {
              return (
                <button
                  type="button"
                  dir="ltr"
                  onClick={() => {
                    console.info('[md-reader open]', {
                      rawHref: raw,
                      source: 'code',
                      where: 'reader',
                    })
                    openMdReader(raw, 'code')
                  }}
                  className="rounded bg-surface-2 px-1 py-0.5 text-[0.92em] font-mono text-blue-600 hover:underline underline-offset-2 cursor-pointer"
                >
                  {children}
                </button>
              )
            }
            return (
              <code
                dir="ltr"
                className="rounded bg-surface-2 px-1 py-0.5 text-[0.92em] font-mono text-fg-1"
              >
                {children}
              </code>
            )
          },
          a: ({ href, children }) => {
            if (href && href.startsWith(GLYPH_FILE_SCHEME)) {
              const encoded = href.slice(GLYPH_FILE_SCHEME.length)
              return (
                <a
                  href={href}
                  onClick={(e) => {
                    e.preventDefault()
                    console.info('[md-reader open]', {
                      rawHref: encoded,
                      source: 'plain',
                      where: 'reader',
                    })
                    openMdReader(encoded, 'plain')
                  }}
                  dir="ltr"
                  className="text-blue-600 underline hover:text-blue-800 cursor-pointer"
                >
                  {children}
                </a>
              )
            }
            return (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault()
                  if (href) {
                    invoke('open_with_default_app', { path: href }).catch(
                      (err) =>
                        console.error('[md-reader external open] failed', {
                          href,
                          error: String(err),
                        }),
                    )
                  }
                }}
                dir="ltr"
                className="text-blue-600 underline hover:text-blue-800 cursor-pointer"
              >
                {children}
              </a>
            )
          },
          strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          hr: () => <hr className="my-4 border-default" />,
          table: ({ children }) => {
            // Block-level Hebrew-bias detection at the table boundary so a
            // Hebrew-context table flows RTL (column 1 on the right). Cells
            // below use dir="auto" so each one flips per its own content —
            // a pure-English file-path cell stays LTR-aligned even inside
            // an RTL table.
            const dir = detectDir(extractText(children))
            console.info('[md-reader bidi]', {
              where: 'table',
              dir,
              sample: extractText(children).slice(0, 50),
            })
            return (
              <div className="my-3 overflow-x-auto">
                <table className="text-sm border-collapse" dir={dir}>
                  {children}
                </table>
              </div>
            )
          },
          th: ({ children }) => (
            <th
              dir="auto"
              className="border border-strong px-2 py-1 bg-surface-1 font-semibold text-start"
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td dir="auto" className="border border-strong px-2 py-1">
              {children}
            </td>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

// Local anchor-test variant of remarkLinkifyFilePaths' looksLikeFilePath.
// Duplicated rather than imported because the reader file shouldn't
// reach back into the plugin file just to import a small util — keeps
// the import surface tidy. If we ever change the regex shape, change
// both. Plan §6.2.
function looksLikePathToken(
  text: string,
  extensions: readonly string[],
): boolean {
  const escaped = extensions
    .map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const anchored = new RegExp(
    String.raw`^[A-Za-z0-9_./\\\-~:]+\.(?:` + escaped + String.raw`)$`,
    'i',
  )
  return anchored.test(text)
}

// ─────────────────────────── reader shell ───────────────────────────

type LoadState =
  | { kind: 'loading' }
  | { kind: 'loaded'; content: string }
  | { kind: 'not-found' }
  | { kind: 'too-large'; sizeBytes: number; limitBytes: number }
  | { kind: 'read-failed'; error: string }
  | { kind: 'not-a-file' }
  | { kind: 'no-cwd' }
  | { kind: 'unresolvable' }

interface FileStat {
  exists: boolean
  is_file: boolean
  size: number
}

function ReaderShell({
  rawPath,
  resolvedPath,
  initialState,
  settings,
  onClose,
}: {
  rawPath: string
  resolvedPath: string | null
  initialState: LoadState
  settings: ResolvedMarkdownReaderConfig
  onClose: () => void
}) {
  const { t } = useTranslation('chat')
  // Lazy initializer — runs once on mount. Parent passes `key` keyed
  // on resolvedPath so a fresh click remounts ReaderShell and this
  // initializes against the new path. Avoids the "sync state with
  // prop" anti-pattern (and the lint rule that flags it).
  const [state, setState] = useState<LoadState>(() => initialState)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  // Initialize to 0; populated in the mount effect below. Pure-render
  // values can't read Date.now() per react-hooks/purity.
  const openedAtRef = useRef<number>(0)

  const ext = resolvedPath ? extOf(resolvedPath) : extOf(rawPath)
  const isMarkdown = ext === 'md' || ext === 'markdown'
  const fileName = basename(resolvedPath ?? rawPath)
  const fontSizePx = FONT_SIZE_PX[settings.fontSize]
  const columnPx = COLUMN_WIDTH_PX[settings.columnWidth]
  const limitBytes = Math.max(1, settings.maxFileSizeMB) * 1024 * 1024

  // Focus the close button on mount so keyboard users see the focus
  // ring immediately. Matches AttachmentLightbox behavior. Also stamps
  // the open time for the close-event durationMs telemetry.
  useEffect(() => {
    closeBtnRef.current?.focus()
    openedAtRef.current = Date.now()
  }, [])

  // Esc closes. Backdrop click handled inline on the wrapper.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        console.info('[md-reader close]', {
          path: resolvedPath,
          reason: 'esc',
          durationMs: Date.now() - openedAtRef.current,
        })
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, resolvedPath])

  // Load pipeline: stat → maybe read → setState (all in async
  // callbacks; lint allows that). Only runs when the initial state is
  // 'loading' (i.e. the parent didn't pre-decide an error like
  // 'no-cwd'). Mounted-once because the parent re-keys this component
  // on resolvedPath change.
  useEffect(() => {
    if (!resolvedPath) return
    if (state.kind !== 'loading') return
    let cancelled = false
    ;(async () => {
      try {
        console.info('[md-reader load]', { path: resolvedPath, step: 'stat' })
        const stat = await invoke<FileStat>('stat_file', { path: resolvedPath })
        if (cancelled) return
        if (!stat.exists) {
          console.warn('[md-reader load-failed]', {
            path: resolvedPath,
            reason: 'not-found',
          })
          setState({ kind: 'not-found' })
          return
        }
        if (!stat.is_file) {
          console.warn('[md-reader load-failed]', {
            path: resolvedPath,
            reason: 'not-a-file',
          })
          setState({ kind: 'not-a-file' })
          return
        }
        if (stat.size > limitBytes) {
          console.warn('[md-reader oversize]', {
            path: resolvedPath,
            sizeBytes: stat.size,
            limitBytes,
          })
          setState({
            kind: 'too-large',
            sizeBytes: stat.size,
            limitBytes,
          })
          return
        }
        console.info('[md-reader load]', { path: resolvedPath, step: 'read' })
        const content = await invoke<string>('read_file', { path: resolvedPath })
        if (cancelled) return
        const lines = content.split(/\r?\n/).length
        console.info('[md-reader render]', {
          path: resolvedPath,
          bytes: stat.size,
          lines,
        })
        setState({ kind: 'loaded', content })
      } catch (e) {
        if (cancelled) return
        console.warn('[md-reader load-failed]', {
          path: resolvedPath,
          error: String(e),
        })
        setState({ kind: 'read-failed', error: String(e) })
      }
    })()
    return () => {
      cancelled = true
    }
    // state.kind is read once at top to gate the load; we intentionally
    // don't include it in deps — once a final state is reached, this
    // effect should NOT re-run (which would re-fetch). Parent re-keys
    // ReaderShell on resolvedPath change so a new click gets a fresh
    // effect anyway.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedPath, limitBytes])

  const openExternal = useCallback(() => {
    if (!resolvedPath) return
    console.info('[md-reader external-open]', { path: resolvedPath })
    invoke('open_with_default_app', { path: resolvedPath }).catch((err) =>
      console.error('[md-reader external-open] failed', {
        path: resolvedPath,
        error: String(err),
      }),
    )
  }, [resolvedPath])

  const revealInFolder = useCallback(() => {
    if (!resolvedPath) return
    console.info('[md-reader reveal]', { path: resolvedPath })
    invoke('reveal_in_file_manager', {
      path: resolvedPath,
      select: true,
    }).catch((err) =>
      console.error('[md-reader reveal] failed', {
        path: resolvedPath,
        error: String(err),
      }),
    )
  }, [resolvedPath])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('mdReader.dialogLabel', { defaultValue: 'Markdown reader' })}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          console.info('[md-reader close]', {
            path: resolvedPath,
            reason: 'backdrop',
            durationMs: Date.now() - openedAtRef.current,
          })
          onClose()
        }
      }}
    >
      <div
        className="bg-surface-0 text-fg-1 rounded-xl shadow-2xl border border-default flex flex-col"
        style={{ maxHeight: '90vh', width: 'min(95vw, ' + (columnPx + 96) + 'px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          dir="ltr"
          className="flex items-start justify-between gap-3 px-5 py-3 border-b border-default"
        >
          <div className="min-w-0 flex-1">
            <div
              className="text-base font-semibold truncate"
              title={fileName}
            >
              {fileName}
            </div>
            <div
              className="text-[11px] font-mono text-fg-2 truncate"
              title={resolvedPath ?? rawPath}
            >
              {resolvedPath ?? rawPath}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={openExternal}
              disabled={!resolvedPath}
              title={t('mdReader.openExternal', { defaultValue: 'Open with default app' })}
              aria-label={t('mdReader.openExternal', { defaultValue: 'Open with default app' })}
              className="rounded-md border border-default px-2 py-1 text-xs hover:bg-surface-1 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-400"
            >
              ⬈
            </button>
            <button
              type="button"
              onClick={revealInFolder}
              disabled={!resolvedPath}
              title={t('mdReader.revealInFolder', { defaultValue: 'Reveal in folder' })}
              aria-label={t('mdReader.revealInFolder', { defaultValue: 'Reveal in folder' })}
              className="rounded-md border border-default px-2 py-1 text-xs hover:bg-surface-1 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-blue-400"
            >
              📂
            </button>
            <button
              type="button"
              ref={closeBtnRef}
              onClick={() => {
                console.info('[md-reader close]', {
                  path: resolvedPath,
                  reason: 'button',
                  durationMs: Date.now() - openedAtRef.current,
                })
                onClose()
              }}
              title={t('mdReader.close', { defaultValue: 'Close (Esc)' })}
              aria-label={t('mdReader.close', { defaultValue: 'Close (Esc)' })}
              className="rounded-md border border-default px-2.5 py-1 text-base leading-none hover:bg-surface-1 focus:outline-none focus:ring-2 focus:ring-blue-400"
            >
              ×
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1">
          <div
            className="mx-auto px-6 py-5"
            style={{ maxWidth: `${columnPx}px` }}
          >
            {state.kind === 'loading' && (
              <div className="flex items-center justify-center py-12 text-fg-2 text-sm">
                {state.kind === 'loading'
                  ? t('mdReader.loading', { defaultValue: 'Loading…' })
                  : ' ' /* invisible placeholder during the 100ms grace */}
              </div>
            )}
            {state.kind === 'loaded' &&
              (isMarkdown ? (
                <MarkdownBody
                  text={state.content}
                  fontSizePx={fontSizePx}
                  linkifySettings={settings}
                />
              ) : (
                <PlainTextBody text={state.content} fontSizePx={fontSizePx} />
              ))}
            {state.kind === 'not-found' && (
              <ErrorState
                title={t('mdReader.errNotFoundTitle', {
                  defaultValue: "Can't open this file",
                })}
                body={t('mdReader.errNotFoundBody', {
                  defaultValue: "The file doesn't exist at the resolved path.",
                })}
                resolvedPath={resolvedPath}
                onOpenExternal={openExternal}
                showOpenExternal={false}
              />
            )}
            {state.kind === 'not-a-file' && (
              <ErrorState
                title={t('mdReader.errNotFileTitle', {
                  defaultValue: 'Not a file',
                })}
                body={t('mdReader.errNotFileBody', {
                  defaultValue:
                    'The resolved path points to a folder, not a file.',
                })}
                resolvedPath={resolvedPath}
                onOpenExternal={revealInFolder}
                showOpenExternal
                externalLabel={t('mdReader.revealInFolder', {
                  defaultValue: 'Reveal in folder',
                })}
              />
            )}
            {state.kind === 'too-large' && (
              <ErrorState
                title={t('mdReader.errTooLargeTitle', {
                  defaultValue: 'File too large to preview here',
                })}
                body={t('mdReader.errTooLargeBody', {
                  defaultValue:
                    'This file is {{sizeMB}} MB, above the {{limitMB}} MB preview limit. Open it with your default app instead.',
                  sizeMB: (state.sizeBytes / (1024 * 1024)).toFixed(1),
                  limitMB: (state.limitBytes / (1024 * 1024)).toFixed(0),
                })}
                resolvedPath={resolvedPath}
                onOpenExternal={openExternal}
                showOpenExternal
              />
            )}
            {state.kind === 'read-failed' && (
              <ErrorState
                title={t('mdReader.errReadTitle', {
                  defaultValue: "Can't preview this file",
                })}
                body={state.error}
                resolvedPath={resolvedPath}
                onOpenExternal={openExternal}
                showOpenExternal
              />
            )}
            {state.kind === 'no-cwd' && (
              <ErrorState
                title={t('mdReader.errNoCwdTitle', {
                  defaultValue: 'No workspace to resolve against',
                })}
                body={t('mdReader.errNoCwdBody', {
                  defaultValue:
                    'This is a relative path but no workspace is active. Open a project first, then try again.',
                })}
                resolvedPath={null}
                onOpenExternal={openExternal}
                showOpenExternal={false}
              />
            )}
            {state.kind === 'unresolvable' && (
              <ErrorState
                title={t('mdReader.errBadPathTitle', {
                  defaultValue: 'Invalid path',
                })}
                body={rawPath}
                resolvedPath={null}
                onOpenExternal={openExternal}
                showOpenExternal={false}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function ErrorState({
  title,
  body,
  resolvedPath,
  onOpenExternal,
  showOpenExternal,
  externalLabel,
}: {
  title: string
  body: string
  resolvedPath: string | null
  onOpenExternal: () => void
  showOpenExternal: boolean
  externalLabel?: string
}) {
  const { t } = useTranslation('chat')
  return (
    <div className="py-10 flex flex-col items-center text-center gap-3">
      <div className="text-base font-semibold">{title}</div>
      <div className="text-sm text-fg-2 max-w-md whitespace-pre-wrap break-words">
        {body}
      </div>
      {resolvedPath && (
        <div className="text-[11px] font-mono text-fg-2 truncate max-w-full px-4">
          {resolvedPath}
        </div>
      )}
      {showOpenExternal && (
        <button
          type="button"
          onClick={onOpenExternal}
          className="mt-2 rounded bg-blue-600 text-white px-3 py-1.5 text-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-400"
        >
          {externalLabel ??
            t('mdReader.openExternal', {
              defaultValue: 'Open with default app',
            })}
        </button>
      )}
    </div>
  )
}

// ─────────────────────────── top-level component ───────────────────────────

interface MarkdownReaderProps {
  workspaceCwd: string | null
  settings: ResolvedMarkdownReaderConfig
}

interface ReaderState {
  open: boolean
  rawPath: string | null
  resolvedPath: string | null
  initial: LoadState
  source: MdReaderSource | null
}

const CLOSED: ReaderState = {
  open: false,
  rawPath: null,
  resolvedPath: null,
  initial: { kind: 'loading' },
  source: null,
}

export function MarkdownReader({
  workspaceCwd,
  settings,
}: MarkdownReaderProps) {
  const [state, setState] = useState<ReaderState>(CLOSED)

  // Register the module-level dispatcher. Re-registers whenever
  // workspaceCwd changes so resolution captures the latest cwd in
  // closure. The cleanup nulls the dispatcher on unmount.
  useEffect(() => {
    const dispatch: MdReaderDispatch = (rawPath, source) => {
      const decoded = (() => {
        try {
          return decodeURIComponent(rawPath)
        } catch {
          return rawPath
        }
      })()
      const { resolved, strategy } = resolvePath(decoded, workspaceCwd)
      console.info('[md-reader resolve]', {
        input: decoded,
        resolved,
        strategy,
        cwd: workspaceCwd,
      })
      let initial: LoadState = { kind: 'loading' }
      if (strategy === 'no-cwd') initial = { kind: 'no-cwd' }
      else if (strategy === 'empty') initial = { kind: 'unresolvable' }
      setState({
        open: true,
        rawPath: decoded,
        resolvedPath: resolved,
        initial,
        source,
      })
    }
    setMdReaderDispatch(dispatch)
    return () => setMdReaderDispatch(null)
  }, [workspaceCwd])

  const onClose = useCallback(() => {
    setState(CLOSED)
  }, [])

  if (!state.open || state.rawPath == null) return null
  return (
    // Re-mount ReaderShell on every new path so its lazy useState
    // re-initializes against the new initialState. Avoids the
    // sync-state-to-props anti-pattern that lint flags.
    <ReaderShell
      key={state.rawPath ?? 'empty'}
      rawPath={state.rawPath}
      resolvedPath={state.resolvedPath}
      initialState={state.initial}
      settings={settings}
      onClose={onClose}
    />
  )
}
