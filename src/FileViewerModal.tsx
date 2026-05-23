// Phase 5 startup-perf (_plans/2026-05-22-startup-performance.md).
// Extracted from App.tsx into its own file so React.lazy() can defer
// the entire CodeMirror chunk (~740 KB minified including the 6 @uiw
// per-theme packs + all @codemirror/lang-* parsers) until the user
// actually opens a file. Before Phase 5 these imports were eager and
// parsed on every cold launch even though most sessions never open
// the file viewer.
//
// What lives here:
// - All CodeMirror imports (@uiw/react-codemirror, theme packs,
//   language extensions, EditorState/View)
// - getLanguageExtension: file extension → CodeMirror lang extension
// - resolveCodeMirrorTheme: theme's codeMirrorThemeKey → Extension
// - FileViewerModal: the component itself
//
// What stays in App.tsx:
// - CodeViewerSettings type + DEFAULT_CODE_VIEWER constant — settings
//   shape, used in many places beyond this modal
// - The viewerState open/close state + the call site under Suspense

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { invoke } from '@tauri-apps/api/core'
import CodeMirror from '@uiw/react-codemirror'
import { vscodeLight, vscodeDark } from '@uiw/codemirror-theme-vscode'
// PR-polish: per-theme CodeMirror packages. Six of the 15 bundled themes
// have matching @uiw CM exports; the rest fall through to vscode-light
// or vscode-dark via resolveCodeMirrorTheme below (so the code viewer
// still flips per theme appearance, just without the per-palette syntax
// fidelity for Catppuccin / Rose Pine / Glyph / High Contrast).
import { dracula as cmDracula } from '@uiw/codemirror-theme-dracula'
import { nord as cmNord } from '@uiw/codemirror-theme-nord'
import { tokyoNight as cmTokyoNight } from '@uiw/codemirror-theme-tokyo-night'
import { tokyoNightDay as cmTokyoNightDay } from '@uiw/codemirror-theme-tokyo-night-day'
import { gruvboxDark as cmGruvboxDark } from '@uiw/codemirror-theme-gruvbox-dark'
import {
  solarizedLight as cmSolarizedLight,
  solarizedDark as cmSolarizedDark,
} from '@uiw/codemirror-theme-solarized'
import type { Extension } from '@codemirror/state'
// PR-3: imported transitively via @uiw/react-codemirror's peer deps -
// resolvable in node_modules but not pinned in package.json. Used by
// the code viewer settings to toggle line wrap and set tab size.
import { EditorView } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { javascript } from '@codemirror/lang-javascript'
import { json as cmJson } from '@codemirror/lang-json'
import { markdown as cmMarkdown } from '@codemirror/lang-markdown'
import { rust as cmRust } from '@codemirror/lang-rust'
import { python as cmPython } from '@codemirror/lang-python'
import { html as cmHtml } from '@codemirror/lang-html'
import { css as cmCss } from '@codemirror/lang-css'
import type { ThemeMeta } from './themes/registry'

// Map file extension → CodeMirror language extension. Returns null when
// we don't have a parser for the language; CodeMirror still renders the
// file, just without syntax highlighting.
function getLanguageExtension(filename: string): Extension | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return javascript({ jsx: true })
    case 'ts':
    case 'tsx':
    case 'mts':
    case 'cts':
      return javascript({ jsx: true, typescript: true })
    case 'json':
    case 'jsonc':
      return cmJson()
    case 'md':
    case 'mdx':
    case 'markdown':
      return cmMarkdown()
    case 'rs':
      return cmRust()
    case 'py':
    case 'pyi':
      return cmPython()
    case 'html':
    case 'htm':
    case 'xhtml':
      return cmHtml()
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return cmCss()
    default:
      return null
  }
}

// PR-polish: resolve a CodeMirror Extension from a theme's
// codeMirrorThemeKey. Six of the 15 bundled themes ship as @uiw
// packages; the rest fall through to vscode-light/dark by appearance.
// Catppuccin and Rose Pine don't ship as @uiw packages (different
// upstream maintainers); for now those themes use tokyo-night /
// vscode-light as visual approximations. A community PR could swap
// in @catppuccin/codemirror or rose-pine/codemirror later - the
// fallback table is the only thing to touch.
function resolveCodeMirrorTheme(
  cmKey: ThemeMeta['codeMirrorThemeKey'],
  appearance: 'light' | 'dark'
): Extension {
  switch (cmKey) {
    case 'vscode-light':
      return vscodeLight
    case 'vscode-dark':
      return vscodeDark
    case 'dracula':
      return cmDracula
    case 'nord':
      return cmNord
    case 'tokyo-night':
      return cmTokyoNight
    case 'tokyo-night-day':
      return cmTokyoNightDay
    case 'gruvbox-dark':
      return cmGruvboxDark
    case 'gruvbox-light':
      // No light variant in @uiw - fall through to vscode-light so
      // the editor doesn't render dark-on-dark.
      return vscodeLight
    case 'solarized-light':
      return cmSolarizedLight
    case 'solarized-dark':
      return cmSolarizedDark
    case 'catppuccin-latte':
    case 'rose-pine-dawn':
      return vscodeLight
    case 'catppuccin-mocha':
      // Visually closest installed dark theme (purple-mauve accent
      // family). Tokyo Night > vscode-dark for Catppuccin Mocha
      // because the keyword/string hues are nearer.
      return cmTokyoNight
    case 'rose-pine':
      return cmTokyoNight
    default:
      return appearance === 'dark' ? vscodeDark : vscodeLight
  }
}

// Mirror of App.tsx's CodeViewerSettings shape — declared locally to
// keep this module self-contained. App.tsx's interface is structurally
// identical; TypeScript reconciles via duck typing at the call site.
interface CodeViewerLike {
  theme: 'vscode-light' | 'vscode-dark' | 'auto'
  lineNumbers: boolean
  softWrap: boolean
  tabSize: number
  fontSize: number
}

const DEFAULT_CODE_VIEWER_FALLBACK: CodeViewerLike = {
  theme: 'auto',
  lineNumbers: true,
  softWrap: false,
  tabSize: 2,
  fontSize: 13,
}

export interface FileViewerModalProps {
  path: string
  initialEdit?: boolean
  onClose: () => void
  // PR-3: user's code-viewer preferences. Optional so callers that
  // haven't been updated still render with sensible defaults.
  codeViewer?: CodeViewerLike
  // Used when codeViewer.theme === 'auto' to follow Glyph's overall
  // light/dark resolution. Passed through rather than read via context
  // so the modal stays prop-driven.
  resolvedTheme?: 'light' | 'dark'
  // PR-polish: the active theme's codeMirrorThemeKey. When 'auto' is
  // selected AND this is set, the editor uses resolveCodeMirrorTheme
  // so the syntax colors match the active theme (Dracula's pink
  // keywords, Nord's frost-blue, etc.) instead of falling through to
  // vscode-light/dark. Optional - the modal stays self-sufficient if
  // no key is provided.
  activeCodeMirrorThemeKey?: ThemeMeta['codeMirrorThemeKey']
}

// File viewer / editor modal. Opens read-only by default with a path
// header and an "Edit" button to switch to an editable textarea. Save
// writes via the Rust write_file command, Cancel discards local edits.
export default function FileViewerModal({
  path,
  initialEdit,
  onClose,
  codeViewer,
  resolvedTheme,
  activeCodeMirrorThemeKey,
}: FileViewerModalProps) {
  const { t: tr } = useTranslation('modals')
  const [content, setContent] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [editMode, setEditMode] = useState(initialEdit ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    invoke<string>('read_file', { path })
      .then((c) => {
        if (cancelled) return
        setContent(c)
        setDraft(c)
      })
      .catch((e) => {
        if (cancelled) return
        setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [path])

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await invoke('write_file', { path, content: draft })
      setContent(draft)
      setEditMode(false)
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editMode) onClose()
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && editMode) {
        e.preventDefault()
        save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editMode, draft])

  const cancelEdit = () => {
    setDraft(content ?? '')
    setEditMode(false)
  }

  const isDirty = editMode && draft !== (content ?? '')
  const fileName = path.split(/[\\/]/).pop() ?? path

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        dir="ltr"
        className="w-full max-w-4xl h-[80vh] bg-surface-0 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="border-b border-default px-4 py-2.5 flex items-center justify-between bg-surface-1">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-mono font-semibold text-fg-1 truncate">
              {fileName}
            </div>
            <div className="text-[11px] font-mono text-fg-2 truncate" title={path}>
              {path}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {error && (
              <span className="text-xs text-red-600 font-mono max-w-[200px] truncate" title={error}>
                {error}
              </span>
            )}
            {!editMode ? (
              <button
                onClick={() => setEditMode(true)}
                disabled={content == null}
                className="rounded-lg border border-strong px-3 py-1 text-sm hover:bg-surface-2 disabled:opacity-40"
              >
                Edit
              </button>
            ) : (
              <>
                <button
                  onClick={cancelEdit}
                  disabled={saving}
                  className="rounded-lg border border-strong px-3 py-1 text-sm hover:bg-surface-2"
                >
                  Cancel
                </button>
                <button
                  onClick={save}
                  disabled={saving || !isDirty}
                  className="rounded-lg bg-blue-600 px-3 py-1 text-sm text-white hover:bg-blue-700 disabled:bg-border-strong disabled:cursor-not-allowed"
                  title="Ctrl+S"
                >
                  {saving ? 'Saving...' : 'Save'}
                </button>
              </>
            )}
            <button
              onClick={onClose}
              className="rounded-lg text-fg-3 hover:text-fg-1 px-2 text-lg leading-none"
              aria-label={tr('fileViewer.closeAria')}
              title="Esc"
            >
              ×
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-hidden bg-surface-0">
          {content == null && !error ? (
            <div className="h-full flex items-center justify-center text-fg-3 text-sm">
              {tr('sidebarTree.loading')}
            </div>
          ) : error && content == null ? (
            // PR-4 hotfix: read_file returns a UTF-8 string. Binary
            // files (xlsx, png, pdf, zip, exe...) fail with "stream did
            // not contain valid UTF-8" or similar. Instead of leaving
            // the user staring at a red error, offer the OS default
            // app via open_with_default_app - the existing Rust
            // command already wired for the file-tree's "Open with
            // default app" right-click. Same primitive, new caller.
            <div
              dir="rtl"
              className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <div className="text-sm text-fg-1 max-w-md">
                {tr('fileViewer.binaryWarning')}
              </div>
              <div
                dir="ltr"
                className="text-xs font-mono text-fg-2 max-w-md break-all"
              >
                {error}
              </div>
              <button
                type="button"
                onClick={() => {
                  console.info('[glyph file-viewer] open externally', { path })
                  invoke('open_with_default_app', { path }).catch((e) => {
                    console.error(
                      '[glyph file-viewer] open externally failed',
                      e
                    )
                  })
                }}
                className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700"
              >
                {tr('fileViewer.openExternal')}
              </button>
            </div>
          ) : (
            (() => {
              const lang = getLanguageExtension(fileName)
              // PR-3: build the CodeMirror config from the user's
              // codeViewer settings (with safe defaults). Theme,
              // line-numbers, soft-wrap, tab-size, font-size are all
              // independently customizable in Settings > Code viewer.
              const cv = codeViewer ?? DEFAULT_CODE_VIEWER_FALLBACK
              // PR-polish: 'auto' resolves to the active theme's CM key
              // when provided (so Dracula gets Dracula syntax, Nord gets
              // Nord, etc.); falls through to vscode-light/dark for
              // themes without a matching @uiw CM package (Catppuccin,
              // Rose Pine, Glyph defaults, High Contrast). The legacy
              // 'vscode-light' / 'vscode-dark' explicit overrides still
              // win when the user picks them in Settings.
              const themeResolved =
                cv.theme === 'auto'
                  ? activeCodeMirrorThemeKey
                    ? resolveCodeMirrorTheme(
                        activeCodeMirrorThemeKey,
                        resolvedTheme ?? 'light'
                      )
                    : resolvedTheme === 'dark'
                      ? vscodeDark
                      : vscodeLight
                  : cv.theme === 'vscode-dark'
                    ? vscodeDark
                    : vscodeLight
              const exts = [
                ...(lang ? [lang] : []),
                // EditorView.lineWrapping is the canonical "soft wrap"
                // extension for CodeMirror 6. Only added when the user
                // opts in so the default behavior (no wrap, horizontal
                // scroll) matches the old hard-coded look.
                ...(cv.softWrap ? [EditorView.lineWrapping] : []),
                // Tab size as a clamped integer - rule 13 (validate at
                // boundaries) since the value comes from glyph-settings.json.
                EditorState.tabSize.of(
                  Math.min(16, Math.max(1, Math.round(cv.tabSize)))
                ),
              ]
              const fontSizePx = Math.min(
                22,
                Math.max(10, Math.round(cv.fontSize))
              )
              return (
                <div dir="ltr" className="h-full overflow-auto">
                  <CodeMirror
                    value={editMode ? draft : content ?? ''}
                    onChange={(value) => editMode && setDraft(value)}
                    extensions={exts}
                    theme={themeResolved}
                    editable={editMode}
                    readOnly={!editMode}
                    basicSetup={{
                      lineNumbers: cv.lineNumbers,
                      highlightActiveLine: editMode,
                      highlightActiveLineGutter: editMode,
                      foldGutter: true,
                    }}
                    style={{ fontSize: `${fontSizePx}px`, height: '100%' }}
                  />
                </div>
              )
            })()
          )}
        </div>
      </div>
    </div>
  )
}
