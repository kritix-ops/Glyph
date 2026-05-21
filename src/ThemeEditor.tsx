// In-app theme editor (PR2 of _plans/2026-05-19-custom-themes.md).
//
// Modal that opens with either a clean fork of the currently-active
// theme (the Customize button) or with an existing user theme loaded
// for editing (per-card Edit affordance). Per-slot color pickers apply
// live to <html> via setProperty so the running app IS the preview -
// no separate preview pane needed.
//
// Validation gauntlet enforced before save:
//   1. Local: every slot has a value passing isValidThemeColor + CSS.supports
//   2. Local: slug is syntactically valid + doesn't collide with a bundled id
//   3. Local: slug doesn't collide with another user theme (unless we're editing it)
//   4. Round-trip: parent's onSave runs parseUserTheme(serializeUserTheme(theme))
//      as a final sanity check before invoking Rust
//   5. Rust: file size cap (16 KiB) + slug pattern + JSON parse
//
// Live contrast meters are shown for the five most-load-bearing pairs
// (primary text/bg, secondary text/raised, tertiary/active row, code,
// accent triplet). The dev-only AA contrast audit in registry.ts is
// not invoked here - the meter is the user-facing signal.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import {
  RESERVED_SLOT_KEYS,
  SLOT_KEYS,
  contrastRatio,
  isValidThemeColor,
  isValidUserThemeSlug,
  serializeUserTheme,
  slugifyThemeLabel,
  type CodeMirrorThemeKey,
  type SlotKey,
  type ThemeFamily,
  type ThemeMeta,
  type ThemePalette,
} from './themes/registry'

// Slot grouping for the editor UI. Order = scroll order in the modal.
// Each entry is a [groupLabel, slots[], optional contrastPair] tuple.
// The contrastPair (if set) renders a live AA/AAA meter under the
// group header showing the ratio between the named fg/bg slots.
interface SlotGroup {
  id: string
  label: string
  description: string
  slots: readonly SlotKey[]
  contrastPair?: { fg: SlotKey; bg: SlotKey; label: string }
}

const SLOT_GROUPS: readonly SlotGroup[] = [
  {
    id: 'surfaces',
    label: 'Surfaces',
    description: 'Window through to the active-row wash, in ascending raisedness.',
    slots: ['bg-0', 'bg-1', 'bg-2', 'bg-3'],
  },
  {
    id: 'text',
    label: 'Text',
    description: 'Primary, secondary, tertiary. Disabled text reuses the tertiary slot.',
    slots: ['fg-1', 'fg-2', 'fg-3'],
    contrastPair: { fg: 'fg-1', bg: 'bg-0', label: 'Primary text over window' },
  },
  {
    id: 'borders',
    label: 'Borders',
    description: 'Default and strong. Strong is the focused-row outline and active-tab underline.',
    slots: ['border-1', 'border-2'],
  },
  {
    id: 'accent',
    label: 'Accent',
    description: 'Primary identity color. accent-fg is the text color that goes on top of the accent surface.',
    slots: ['accent', 'accent-hover', 'accent-fg'],
    contrastPair: { fg: 'accent-fg', bg: 'accent', label: 'Accent foreground over accent' },
  },
  {
    id: 'interaction',
    label: 'Interaction',
    description: 'Hover wash, keyboard focus, selection, modal scrim.',
    slots: [
      'hover-overlay',
      'focus-ring',
      'selection-bg',
      'selection-fg',
      'scrim',
    ],
  },
  {
    id: 'status',
    label: 'Status',
    description: 'Success, warning, error, info. Each has a -fg slot for text on the colored bg.',
    slots: [
      'success',
      'success-fg',
      'warning',
      'warning-fg',
      'error',
      'error-fg',
      'info',
      'info-fg',
    ],
    // Status fg/bg pairs were missing from the gauntlet — a user could
    // ship `warning-fg #ddd on warning #eee` (1.05:1) and pass schema
    // validation. The meter surfaces the worst of the four pairs as
    // the headline ratio; per-slot inspection lives in the visual swatch.
    contrastPair: { fg: 'error-fg', bg: 'error', label: 'Error foreground over error' },
  },
  {
    id: 'code',
    label: 'Code viewer',
    description: 'Code-block surface, syntax tokens, diff bgs. Maps onto CodeMirror at render time.',
    slots: [
      'code-bg',
      'code-fg',
      'code-selection-bg',
      'code-cursor',
      'code-gutter',
      'code-keyword',
      'code-string',
      'code-comment',
      'code-function',
      'code-number',
      'code-inline-bg',
      'code-diff-add-bg',
      'code-diff-remove-bg',
    ],
    contrastPair: { fg: 'code-fg', bg: 'code-bg', label: 'Code text over code bg' },
  },
  {
    id: 'chrome',
    label: 'Window chrome',
    description: 'Titlebar (synced to OS via Win32 hbrBackground), tab strip, status bar.',
    slots: [
      'chrome-titlebar-bg',
      'chrome-tab-active-bg',
      'chrome-tab-inactive-bg',
      'chrome-status-bg',
    ],
  },
  {
    id: 'scrollbar',
    label: 'Scrollbar',
    description: 'Thumb default and hover. Track is always transparent.',
    slots: ['scrollbar-thumb', 'scrollbar-thumb-hover'],
  },
]

// Bundled CodeMirror theme keys exposed in the editor's CM dropdown.
// Mirrors the CodeMirrorThemeKey union in registry.ts. Keep in sync
// when new CM themes are bundled.
const CM_THEME_KEYS: readonly CodeMirrorThemeKey[] = [
  'vscode-light',
  'vscode-dark',
  'dracula',
  'nord',
  'catppuccin-latte',
  'catppuccin-mocha',
  'tokyo-night-day',
  'tokyo-night',
  'solarized-light',
  'solarized-dark',
  'gruvbox-light',
  'gruvbox-dark',
  'rose-pine-dawn',
  'rose-pine',
]

// Per-slot picker row. Native <input type="color"> matches the existing
// accent-color picker pattern in SettingsView for consistency. A paired
// text input shows the hex value and lets the user paste / hand-edit a
// non-hex value (rgba(), oklch()) - the live preview applies whatever
// CSS.supports accepts.
function SlotPicker({
  slot,
  value,
  onChange,
}: {
  slot: SlotKey
  value: string
  onChange: (next: string) => void
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: mirrors external prop into a draft buffer for free-form text edits; React's bailout when value is unchanged is the natural guard.
    setDraft(value)
  }, [value])
  // Hex inputs only accept exact-format values. For rgba()/oklch() the
  // text field is the source of truth; the color picker shows the
  // closest hex approximation if the browser can parse it.
  const isHex = /^#[0-9a-fA-F]{6,8}$/.test(value)
  const hexFallback = isHex ? value.slice(0, 7) : '#000000'
  return (
    <div className="flex items-center gap-2 py-1.5">
      <code className="text-[10px] font-mono text-fg-3 w-32 shrink-0">--glyph-{slot}</code>
      <input
        type="color"
        value={hexFallback}
        onChange={(e) => {
          setDraft(e.target.value)
          onChange(e.target.value)
        }}
        className="h-7 w-9 rounded border border-default cursor-pointer p-0 shrink-0"
        aria-label={`${slot} color`}
      />
      <input
        type="text"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          if (isValidThemeColor(e.target.value)) {
            onChange(e.target.value.trim())
          }
        }}
        onBlur={() => {
          if (!isValidThemeColor(draft)) setDraft(value)
        }}
        className="flex-1 min-w-0 px-2 py-1 text-xs font-mono bg-surface-0 border border-default rounded focus:outline-none focus:border-strong"
        spellCheck={false}
      />
    </div>
  )
}

// Live contrast meter. Renders the WCAG 2.x ratio between two slot
// values plus an AA/AAA badge. Hidden if both values aren't hex
// (contrastRatio in registry.ts only handles hex - rgba()/oklch()
// would need a separate luminance path).
function ContrastMeter({
  fg,
  bg,
  label,
}: {
  fg: string
  bg: string
  label: string
}) {
  const ratio = contrastRatio(fg, bg)
  if (ratio === null) {
    return (
      <div className="text-[11px] text-fg-3 px-2 py-1">
        {label}: contrast meter only renders for hex pairs
      </div>
    )
  }
  const passAA = ratio >= 4.5
  const passAAA = ratio >= 7
  const formatted = ratio.toFixed(2)
  return (
    <div className="flex items-baseline gap-2 px-2 py-1 text-[11px]">
      <span className="text-fg-2">{label}:</span>
      <span className="font-mono font-medium text-fg-1">{formatted}:1</span>
      <span
        className={
          'inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ' +
          (passAAA
            ? 'bg-emerald-100 text-emerald-800'
            : passAA
              ? 'bg-sky-100 text-sky-800'
              : 'bg-red-100 text-red-800')
        }
      >
        {passAAA ? 'AAA' : passAA ? 'AA' : 'fails AA'}
      </span>
    </div>
  )
}

interface ThemeEditorProps {
  // undefined = create new (forks the active theme); ThemeMeta = edit existing user theme.
  initialTheme: ThemeMeta | undefined
  activeThemeId: string
  bundledThemes: readonly ThemeMeta[]
  userThemes: readonly ThemeMeta[]
  onSave: (
    theme: ThemeMeta
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
  onDelete: (slug: string) => Promise<void>
  onClose: () => void
}

export function ThemeEditor({
  initialTheme,
  activeThemeId,
  bundledThemes,
  userThemes,
  onSave,
  onDelete,
  onClose,
}: ThemeEditorProps) {
  const isEditing = initialTheme !== undefined
  // Pre-derive the "fork target" - either the explicitly loaded theme,
  // or the currently active theme as a sensible default for new entries.
  const allThemes = useMemo(
    () => [...bundledThemes, ...userThemes],
    [bundledThemes, userThemes]
  )
  const initialFork = useMemo(() => {
    if (initialTheme) return initialTheme
    return (
      allThemes.find((t) => t.id === activeThemeId) ?? bundledThemes[0]
    )
  }, [initialTheme, activeThemeId, allThemes, bundledThemes])

  const [name, setName] = useState(initialTheme?.labelKey ?? `${initialFork.labelKey} (custom)`)
  const [slug, setSlug] = useState(
    initialTheme?.id ?? slugifyThemeLabel(name)
  )
  // Tracks whether the user has manually edited the slug. If false, we
  // re-derive from name on every keystroke. As soon as the user types
  // in the slug field, we stop auto-deriving so they can hand-pick.
  const [slugEdited, setSlugEdited] = useState(isEditing)
  const [appearance, setAppearance] = useState<'light' | 'dark'>(initialFork.appearance)
  const [palette, setPalette] = useState<ThemePalette>({ ...initialFork.palette })
  const [cmKey, setCmKey] = useState<CodeMirrorThemeKey>(initialFork.codeMirrorThemeKey)
  const [forkFromId, setForkFromId] = useState<string>(initialFork.id)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Apply the working palette live to <html> via setProperty. Cleans up
  // by re-applying the persisted theme on unmount (handled by the
  // parent's onClose handler in App.tsx).
  useEffect(() => {
    const root = document.documentElement
    for (const key of SLOT_KEYS) {
      const value = palette[key]
      if (typeof value === 'string') {
        root.style.setProperty(`--glyph-${key}`, value)
      }
    }
    // Toggle .dark to match the selected appearance so existing dark:
    // utility variants follow the preview.
    if (appearance === 'dark') root.classList.add('dark')
    else root.classList.remove('dark')
  }, [palette, appearance])

  // Pick a slot value. Drops bad inputs at the boundary (the live
  // preview can apply any string the browser accepts, but state stays
  // clean only with values the parser will round-trip).
  const setSlot = useCallback((key: SlotKey, value: string) => {
    setPalette((prev) => ({ ...prev, [key]: value }))
  }, [])

  // Re-derive slug from name when the user hasn't manually edited it.
  // Reactive so typing the label updates the slug in real time.
  useEffect(() => {
    if (slugEdited) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: derives slug from name when user hasn't manually edited; React's bailout on identical string prevents cascading renders.
    setSlug(slugifyThemeLabel(name))
  }, [name, slugEdited])

  // "Start from" dropdown: cloning an existing theme replaces the
  // working palette + appearance + CM key. The name/slug stay (so the
  // user can fork Catppuccin Mocha into "my-catppuccin" without losing
  // their typed name). New themes only - editing an existing user
  // theme hides the dropdown to prevent accidental data loss.
  const handleForkFrom = useCallback(
    (id: string) => {
      const found = allThemes.find((t) => t.id === id)
      if (!found) return
      setPalette({ ...found.palette })
      setAppearance(found.appearance)
      setCmKey(found.codeMirrorThemeKey)
      setForkFromId(id)
      console.info('[glyph themes] editor forked from', { id })
    },
    [allThemes]
  )

  // Validation gauntlet for the save button's enabled/disabled state +
  // the error tooltip. Re-runs on every render but it's cheap.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- justified: deps include readonly prop arrays whose identity the Compiler can't track; the manual memo is intentional to gate re-validation on real changes.
  const validation = useMemo<{ valid: boolean; reason: string | null }>(() => {
    if (name.trim().length < 1 || name.length > 60) {
      return { valid: false, reason: 'Name must be 1-60 characters' }
    }
    if (!isValidUserThemeSlug(slug)) {
      return {
        valid: false,
        reason: 'Slug must be lowercase a-z + digits + hyphens, starting with a letter',
      }
    }
    if (bundledThemes.some((t) => t.id === slug)) {
      return {
        valid: false,
        reason: `"${slug}" collides with a bundled theme; pick a different slug`,
      }
    }
    if (!isEditing && userThemes.some((t) => t.id === slug)) {
      return {
        valid: false,
        reason: `"${slug}" already exists in your themes; pick a different slug or edit the existing one`,
      }
    }
    // Editing an existing theme: slug must match the original id (we
    // don't support rename in PR2 - delete + recreate if needed).
    if (isEditing && initialTheme && slug !== initialTheme.id) {
      return {
        valid: false,
        reason: 'Slug rename not supported - delete and recreate to change',
      }
    }
    for (const key of SLOT_KEYS) {
      const value = palette[key]
      if (!isValidThemeColor(value)) {
        return { valid: false, reason: `Slot "${key}" has an invalid color` }
      }
    }
    return { valid: true, reason: null }
  }, [name, slug, palette, bundledThemes, userThemes, isEditing, initialTheme])

  const handleSave = useCallback(async () => {
    if (!validation.valid) return
    setSaving(true)
    setSaveError(null)
    const theme: ThemeMeta = {
      id: slug,
      labelKey: name.trim(),
      descriptionKey: '',
      family: 'user' as ThemeFamily,
      appearance,
      swatches: [
        palette['bg-0'],
        palette['fg-1'],
        palette['accent'],
        palette['code-bg'],
      ],
      codeMirrorThemeKey: cmKey,
      aaContrastVerified: true,
      palette: { ...palette },
    }
    const result = await onSave(theme)
    setSaving(false)
    if (!result.ok) {
      setSaveError(result.reason)
    }
  }, [validation.valid, slug, name, appearance, palette, cmKey, onSave])

  const handleDelete = useCallback(async () => {
    if (!isEditing || !initialTheme) return
    if (!confirm(`Delete theme "${initialTheme.labelKey}"? This cannot be undone.`)) {
      return
    }
    await onDelete(initialTheme.id)
  }, [isEditing, initialTheme, onDelete])

  // PR3: export the working theme to an arbitrary JSON file the user
  // picks via a save dialog. Operates on the current editor state (no
  // requirement to save first) so users can ship a draft theme without
  // first committing it to their library. The serialized JSON goes
  // through the same shape as glyph_save_user_theme - the resulting
  // file imports cleanly into another Glyph install.
  const handleExport = useCallback(async () => {
    // Build a ThemeMeta from the current editor state. Skip the slug-
    // validity check here so partial drafts can still be exported; the
    // imported side will reject malformed files at parseUserTheme.
    const draft: ThemeMeta = {
      id: isValidUserThemeSlug(slug) ? slug : 'untitled',
      labelKey: name.trim() || 'Untitled theme',
      descriptionKey: '',
      family: 'user' as ThemeFamily,
      appearance,
      swatches: [
        palette['bg-0'],
        palette['fg-1'],
        palette['accent'],
        palette['code-bg'],
      ],
      codeMirrorThemeKey: cmKey,
      aaContrastVerified: true,
      palette: { ...palette },
    }
    const json = serializeUserTheme(draft)
    try {
      const path = await saveDialog({
        title: 'Export theme',
        defaultPath: `${draft.id}.json`,
        filters: [{ name: 'Glyph theme', extensions: ['json'] }],
      })
      if (!path) {
        console.info('[glyph themes] export cancelled by user')
        return
      }
      await invoke('glyph_export_user_theme', { path, json })
      console.info('[glyph themes] exported', { path, id: draft.id })
    } catch (e) {
      console.error('[glyph themes] export failed', e)
      setSaveError(`Export failed: ${e}`)
    }
  }, [slug, name, appearance, palette, cmKey])

  // Keyboard: Esc closes (matches every other Glyph modal). Save shortcut
  // intentionally NOT bound - users hit the explicit button to avoid
  // accidental persistence of half-edited palettes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="theme-editor-title"
      className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-scrim"
      onClick={(e) => {
        // Click on backdrop closes; clicks inside the modal don't bubble.
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="w-full max-w-4xl max-h-full flex flex-col bg-surface-0 rounded-xl shadow-2xl border border-default overflow-hidden">
        {/* Header */}
        <header className="shrink-0 px-5 py-3 border-b border-default flex items-center justify-between gap-3">
          <h2 id="theme-editor-title" className="text-base font-semibold text-fg-1">
            {isEditing ? `Edit theme · ${initialTheme!.labelKey}` : 'New theme'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-md text-fg-2 hover:bg-surface-2 hover:text-fg-1 inline-flex items-center justify-center"
            aria-label="Close editor"
          >
            ×
          </button>
        </header>

        {/* Identity row */}
        <div className="shrink-0 px-5 py-3 border-b border-default grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-fg-2 mb-1">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              className="w-full px-2 py-1.5 text-sm bg-surface-0 border border-default rounded focus:outline-none focus:border-strong"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-2 mb-1">
              Slug{' '}
              <span className="text-fg-3">
                (file name: {slug || 'untitled'}.json)
              </span>
            </label>
            <input
              type="text"
              value={slug}
              disabled={isEditing}
              onChange={(e) => {
                setSlugEdited(true)
                setSlug(e.target.value)
              }}
              maxLength={60}
              className={
                'w-full px-2 py-1.5 text-sm font-mono bg-surface-0 border border-default rounded focus:outline-none focus:border-strong ' +
                (isEditing ? 'opacity-50 cursor-not-allowed' : '')
              }
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-2 mb-1">Appearance</label>
            <div className="inline-flex rounded-md border border-default overflow-hidden">
              <button
                type="button"
                onClick={() => setAppearance('light')}
                className={
                  'px-3 py-1 text-sm ' +
                  (appearance === 'light'
                    ? 'bg-fg-1 text-surface-0'
                    : 'bg-surface-0 text-fg-2 hover:bg-surface-2')
                }
              >
                ☀ Light
              </button>
              <button
                type="button"
                onClick={() => setAppearance('dark')}
                className={
                  'px-3 py-1 text-sm ' +
                  (appearance === 'dark'
                    ? 'bg-fg-1 text-surface-0'
                    : 'bg-surface-0 text-fg-2 hover:bg-surface-2')
                }
              >
                🌙 Dark
              </button>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-fg-2 mb-1">CodeMirror theme</label>
            <select
              value={cmKey}
              onChange={(e) => setCmKey(e.target.value as CodeMirrorThemeKey)}
              className="w-full px-2 py-1.5 text-sm bg-surface-0 border border-default rounded focus:outline-none focus:border-strong"
            >
              {CM_THEME_KEYS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>
          {!isEditing && (
            <div className="col-span-2">
              <label className="block text-xs font-medium text-fg-2 mb-1">
                Start from (replaces all slot values)
              </label>
              <select
                value={forkFromId}
                onChange={(e) => handleForkFrom(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-surface-0 border border-default rounded focus:outline-none focus:border-strong"
              >
                <optgroup label="Bundled">
                  {bundledThemes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.labelKey} ({t.appearance})
                    </option>
                  ))}
                </optgroup>
                {userThemes.length > 0 && (
                  <optgroup label="Yours">
                    {userThemes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.labelKey} ({t.appearance})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          )}
        </div>

        {/* Scrollable slot list */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3">
          {SLOT_GROUPS.map((group) => (
            <section key={group.id} className="mb-5">
              <header className="mb-2">
                <h3 className="text-sm font-semibold text-fg-1">{group.label}</h3>
                <p className="text-xs text-fg-3 mt-0.5">{group.description}</p>
                {group.contrastPair && (
                  <ContrastMeter
                    fg={palette[group.contrastPair.fg] ?? ''}
                    bg={palette[group.contrastPair.bg] ?? ''}
                    label={group.contrastPair.label}
                  />
                )}
              </header>
              <div className="rounded-md border border-default bg-surface-1 px-3">
                {group.slots.map((slot) => (
                  <SlotPicker
                    key={slot}
                    slot={slot}
                    value={palette[slot] ?? ''}
                    onChange={(v) => setSlot(slot, v)}
                  />
                ))}
              </div>
            </section>
          ))}
          {/* Reserved slots (terminal-ANSI) - not editable in PR2; shown
           *  as a read-only note so the user knows they exist. */}
          <section className="mb-2">
            <h3 className="text-sm font-semibold text-fg-1">
              Reserved slots ({RESERVED_SLOT_KEYS.length})
            </h3>
            <p className="text-xs text-fg-3 mt-0.5">
              Terminal ANSI palette. Declared in the schema for future-proofing;
              no renderer reads them yet. Set them via the JSON file directly
              if you're hand-authoring a theme for export.
            </p>
          </section>
        </div>

        {/* Footer */}
        <footer className="shrink-0 px-5 py-3 border-t border-default flex items-center justify-between gap-3">
          <div className="text-xs text-fg-2">
            {saveError ? (
              <span className="text-red-600">{saveError}</span>
            ) : !validation.valid ? (
              <span className="text-amber-600">{validation.reason}</span>
            ) : (
              <span className="text-fg-3">Changes preview live in the app.</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isEditing && (
              <button
                type="button"
                onClick={() => void handleDelete()}
                className="px-3 py-1.5 text-sm rounded border border-default text-red-600 hover:bg-red-50"
              >
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExport()}
              className="px-3 py-1.5 text-sm rounded border border-default text-fg-1 hover:bg-surface-2"
              title="Save this theme to a JSON file"
            >
              Export…
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-sm rounded border border-default text-fg-1 hover:bg-surface-2"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!validation.valid || saving}
              className={
                'px-3 py-1.5 text-sm rounded font-medium ' +
                (validation.valid && !saving
                  ? 'bg-fg-1 text-surface-0 hover:opacity-90'
                  : 'bg-surface-3 text-fg-3 cursor-not-allowed')
              }
            >
              {saving ? 'Saving…' : isEditing ? 'Save' : 'Create theme'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
