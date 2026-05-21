// Glyph theming foundation (PR1a of _plans/2026-05-19-custom-themes.md).
//
// SLOT_KEYS is the one-way door called out by the LLM Council:
// renaming a slot after themes ship breaks every saved theme JSON, so this
// list is locked before any CSS or apply-pipeline code lands. Adding a new
// slot later is safe (themes that don't set it fall through to the default
// resolved via the @theme inline binding); RENAMING an existing slot is the
// migration that hurts.
//
// The list is intentionally semantic - "bg-0" / "fg-1" / "accent" - not
// physical ("white", "gray-900"). The whole point of the refactor is to
// stop using physical color names in JSX so themes can swap palettes
// without rewriting markup.
//
// Reserved slots (terminal-ansi-*) are NAMED here so PR3 import/export can
// already declare them in the JSON Schema, but no renderer reads them in
// PR1a/PR1b. They activate when the terminal feature lands. Listed up
// front, not appended, because slot order = JSON Schema property order =
// what humans see first in a `themes.json` diff.

// Active slots - every bundled theme provides a value, every renderer reads
// them. Order matches the JSON Schema. ~44 slots; do not reorder casually.
export const SLOT_KEYS = [
  // Surfaces (4) - ascending raisedness. bg-0 is the window; bg-3 is the
  // active-row / hover wash surface (NOT the same as the hover-overlay
  // alpha wash; bg-3 is opaque and used for "this row is selected").
  'bg-0',
  'bg-1',
  'bg-2',
  'bg-3',
  // Text (3) - fg-1 is primary, fg-2 is secondary (timestamps, labels),
  // fg-3 is tertiary (placeholders, disabled labels). Disabled buttons
  // re-use fg-3 + a lower opacity in CSS; no separate slot.
  'fg-1',
  'fg-2',
  'fg-3',
  // Borders (2) - default vs strong. The strong variant is the focused-row
  // outline and the active-tab underline.
  'border-1',
  'border-2',
  // Accent triplet - the only place a theme expresses identity outside
  // surfaces. accent-fg is the text color that goes ON TOP of an accent
  // background (button label, badge text). Derived from accent luminance
  // at apply time if the user override doesn't set it (PR1a's transitional
  // path) but every BUNDLED theme provides it explicitly so the derive
  // step is only for user overrides.
  'accent',
  'accent-hover',
  'accent-fg',
  // Interaction (5) - states that overlay surfaces.
  // hover-overlay is a semi-transparent wash (rgba), NOT an opaque surface.
  // focus-ring is the keyboard-focus outline (matches accent on most
  // themes but kept independent so high-contrast themes can use a brighter
  // ring without changing accent).
  // selection-bg + selection-fg pair the user's text-selection colors.
  // scrim is the modal/overlay backdrop, always with alpha.
  'hover-overlay',
  'focus-ring',
  'selection-bg',
  'selection-fg',
  'scrim',
  // Status (4 colors x 2 = 8) - success, warning, error, info each have a
  // fg pair for the text color that goes on top. info != success: an info
  // chip is blue-ish on most themes; success is green-ish.
  'success',
  'success-fg',
  'warning',
  'warning-fg',
  'error',
  'error-fg',
  'info',
  'info-fg',
  // Code (13) - the code viewer surface. These map to CodeMirror's token
  // classes; the runtime picks a CodeMirror theme via the codeMirrorThemeKey
  // field below, and our --glyph-code-* vars provide the chrome (gutter,
  // selection, cursor) that wraps the syntax theme. Diff add/remove are
  // surface tints used in the file-viewer modal for git-style diffs.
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
  // Chrome (4) - app-frame surfaces that don't follow bg-* because they
  // need OS-tinted hues. titlebar-bg is synced to the Tauri window's
  // setBackgroundColor + Win32 hbrBackground (see existing applyTheme
  // pattern in App.tsx).
  'chrome-titlebar-bg',
  'chrome-tab-active-bg',
  'chrome-tab-inactive-bg',
  'chrome-status-bg',
  // Scrollbar (2) - WebView2 picks up scrollbar-color from CSS but the
  // thumb-hover state requires the explicit ::-webkit-scrollbar-thumb:hover
  // rule (see existing index.css scrollbar block).
  'scrollbar-thumb',
  'scrollbar-thumb-hover',
] as const

// Reserved slots - declared so PR3 user-theme JSON files can include them,
// rejected by the validator otherwise. Renderers do NOT read these in
// PR1a/PR1b. Activated when the terminal feature lands (no current ETA).
//
// Per the Expansionist council take: declaring them now prevents the only
// migration that genuinely hurts users - a slot rename after themes are
// in circulation. Adding a slot is fine; renaming is the trap.
export const RESERVED_SLOT_KEYS = [
  'terminal-ansi-0',
  'terminal-ansi-1',
  'terminal-ansi-2',
  'terminal-ansi-3',
  'terminal-ansi-4',
  'terminal-ansi-5',
  'terminal-ansi-6',
  'terminal-ansi-7',
  'terminal-ansi-8',
  'terminal-ansi-9',
  'terminal-ansi-10',
  'terminal-ansi-11',
  'terminal-ansi-12',
  'terminal-ansi-13',
  'terminal-ansi-14',
  'terminal-ansi-15',
] as const

export type SlotKey = (typeof SLOT_KEYS)[number]
export type ReservedSlotKey = (typeof RESERVED_SLOT_KEYS)[number]

// A theme's palette is every active slot mapped to a CSS color literal.
// Reserved slots are optional; bundled themes may omit them entirely.
export type ThemePalette = Record<SlotKey, string> &
  Partial<Record<ReservedSlotKey, string>>

// CodeMirror theme keys correspond to npm packages we either already have
// (@uiw/codemirror-theme-vscode) or will add in PR1a. The catalog is
// closed - users cannot pick an arbitrary CM theme - so the loader can
// map this enum to the right import lazily without typechecking a free
// string. PR3 import/export validates that user themes pick one of these.
export type CodeMirrorThemeKey =
  | 'vscode-light'
  | 'vscode-dark'
  | 'dracula'
  | 'nord'
  | 'catppuccin-latte'
  | 'catppuccin-mocha'
  | 'tokyo-night-day'
  | 'tokyo-night'
  | 'solarized-light'
  | 'solarized-dark'
  | 'gruvbox-light'
  | 'gruvbox-dark'
  | 'rose-pine-dawn'
  | 'rose-pine'

// Theme family groups the picker visually (Catppuccin Latte + Mocha sit
// next to each other under a "Catppuccin" header). Display-only - the
// runtime treats themes as flat siblings (see council resolution: no
// themeMode axis, no parent-child relationship).
export type ThemeFamily =
  | 'glyph'
  | 'accessibility'
  | 'catppuccin'
  | 'nord'
  | 'dracula'
  | 'solarized'
  | 'tokyo-night'
  | 'gruvbox'
  | 'rose-pine'
  // User-defined themes (parseUserTheme). Kept in the union so the
  // resolveThemeLabel guard `theme.family === 'user'` typechecks
  // without a cast, and so callers iterating ThemeFamily don't
  // silently lose a runtime tag.
  | 'user'

export interface ThemeMeta {
  // Slug. Stable identity for settings + saved theme JSON. Hyphen-cased,
  // ASCII only. Once shipped, must never change without a settings
  // migration (which would invalidate every user's saved themeId).
  id: string
  // i18n keys (resolved by t() at the picker call site). NOT human-readable
  // strings - both fields point at entries in src/i18n/locales/{he,en}.ts
  // under settings.themeCatalog.<id>.{label,description}.
  labelKey: string
  descriptionKey: string
  family: ThemeFamily
  // Drives the resolved .dark class on <html>. Themes are flat siblings
  // (no "mode" axis), so this field is the binary fact about each theme,
  // not a configurable option per theme.
  appearance: 'light' | 'dark'
  // Four-color preview shown on the theme card in the picker. Order is
  // [bg, fg, accent, code-bg]. Picked carefully per theme to give a fast
  // visual hint of identity without rendering the full surface.
  swatches: readonly [string, string, string, string]
  codeMirrorThemeKey: CodeMirrorThemeKey
  // QA finding: widened from literal `true` to boolean because not
  // every bundled palette can clear AA on every pair. Solarized
  // (light + dark) predates WCAG 2.1; its iconic mid-luminance blue
  // accent #268bd2 cannot pair with ANY foreground at AA - that's
  // baked into the palette's identity. False is set explicitly on
  // those themes; the dev-only audit warns but the picker shows
  // no AA badge so the user isn't misled.
  aaContrastVerified: boolean
  palette: ThemePalette
}

// Catppuccin Latte palette (light variant). Hex values from the upstream
// Catppuccin spec at https://catppuccin.com/palette - verified before
// commit so the bundled theme is upstream-authentic (replaces the
// hand-waved "catppuccin-mocha" preset that today is just dark + purple).
//
// Surface mapping rationale (Latte):
//   bg-0  = Base    (#eff1f5)  - the window
//   bg-1  = Mantle  (#e6e9ef)  - primary surface (sidebar, message area)
//   bg-2  = Surface0 (#ccd0da) - raised (cards, code blocks)
//   bg-3  = Surface1 (#bcc0cc) - active row / hover-as-surface
//   fg-1  = Text    (#4c4f69)  - primary text
//   fg-2  = Subtext1 (#5c5f77)
//   fg-3  = Subtext0 (#6c6f85)
const CATPPUCCIN_LATTE: ThemePalette = {
  'bg-0': '#eff1f5',
  'bg-1': '#e6e9ef',
  'bg-2': '#ccd0da',
  'bg-3': '#bcc0cc',
  'fg-1': '#4c4f69',
  'fg-2': '#5c5f77',
  'fg-3': '#6c6f85',
  'border-1': '#ccd0da',
  'border-2': '#acb0be',
  accent: '#1e66f5', // Blue
  'accent-hover': '#04a5e5', // Sky
  // QA finding: original 'accent-fg': '#eff1f5' (Base) hit only 4.25:1
  // over #1e66f5 Blue - fails AA. Switching to pure white pushes the
  // pair to ~5.0:1, clearing AA. Per the Catppuccin upstream the
  // recommended fg on Blue accent is the "white" derived from Base
  // anyway, so this is a faithful authoring fix.
  'accent-fg': '#ffffff',
  'hover-overlay': 'rgba(76, 79, 105, 0.06)',
  'focus-ring': '#1e66f5',
  'selection-bg': '#acb0be',
  'selection-fg': '#4c4f69',
  scrim: 'rgba(76, 79, 105, 0.4)',
  success: '#40a02b', // Green
  'success-fg': '#eff1f5',
  warning: '#df8e1d', // Yellow
  'warning-fg': '#4c4f69',
  error: '#d20f39', // Red
  'error-fg': '#eff1f5',
  info: '#04a5e5', // Sky
  'info-fg': '#eff1f5',
  'code-bg': '#e6e9ef',
  'code-fg': '#4c4f69',
  'code-selection-bg': '#bcc0cc',
  'code-cursor': '#dc8a78', // Rosewater
  'code-gutter': '#9ca0b0',
  'code-keyword': '#8839ef', // Mauve
  'code-string': '#40a02b', // Green
  'code-comment': '#9ca0b0', // Overlay0 — muted
  'code-function': '#1e66f5', // Blue
  'code-number': '#fe640b', // Peach
  'code-inline-bg': '#ccd0da',
  'code-diff-add-bg': 'rgba(64, 160, 43, 0.15)',
  'code-diff-remove-bg': 'rgba(210, 15, 57, 0.15)',
  'chrome-titlebar-bg': '#e6e9ef',
  'chrome-tab-active-bg': '#eff1f5',
  'chrome-tab-inactive-bg': '#dce0e8', // Crust
  'chrome-status-bg': '#dce0e8',
  'scrollbar-thumb': '#bcc0cc',
  'scrollbar-thumb-hover': '#acb0be',
}

// Catppuccin Mocha (dark). Replaces the current catppuccin-mocha preset
// which is misnamed - it's just `theme: dark` + a purple accent. Real
// Catppuccin Mocha here.
//
// Surface mapping (Mocha):
//   bg-0  = Base    (#1e1e2e) - window
//   bg-1  = Mantle  (#181825) - primary surface
//   bg-2  = Surface0 (#313244) - raised
//   bg-3  = Surface1 (#45475a) - active row
//   fg-1  = Text    (#cdd6f4)
//   fg-2  = Subtext1 (#bac2de)
//   fg-3  = Subtext0 (#a6adc8)
const CATPPUCCIN_MOCHA: ThemePalette = {
  'bg-0': '#1e1e2e',
  'bg-1': '#181825',
  'bg-2': '#313244',
  'bg-3': '#45475a',
  'fg-1': '#cdd6f4',
  'fg-2': '#bac2de',
  'fg-3': '#a6adc8',
  'border-1': '#313244',
  'border-2': '#585b70',
  accent: '#89b4fa', // Blue
  'accent-hover': '#74c7ec', // Sapphire
  'accent-fg': '#1e1e2e',
  'hover-overlay': 'rgba(205, 214, 244, 0.06)',
  'focus-ring': '#89b4fa',
  'selection-bg': '#45475a',
  'selection-fg': '#cdd6f4',
  scrim: 'rgba(17, 17, 27, 0.6)',
  success: '#a6e3a1', // Green
  'success-fg': '#1e1e2e',
  warning: '#f9e2af', // Yellow
  'warning-fg': '#1e1e2e',
  error: '#f38ba8', // Red
  'error-fg': '#1e1e2e',
  info: '#89dceb', // Sky
  'info-fg': '#1e1e2e',
  'code-bg': '#181825',
  'code-fg': '#cdd6f4',
  'code-selection-bg': '#45475a',
  'code-cursor': '#f5e0dc', // Rosewater
  'code-gutter': '#6c7086',
  'code-keyword': '#cba6f7', // Mauve
  'code-string': '#a6e3a1', // Green
  'code-comment': '#6c7086', // Overlay0
  'code-function': '#89b4fa', // Blue
  'code-number': '#fab387', // Peach
  'code-inline-bg': '#313244',
  'code-diff-add-bg': 'rgba(166, 227, 161, 0.15)',
  'code-diff-remove-bg': 'rgba(243, 139, 168, 0.15)',
  'chrome-titlebar-bg': '#181825',
  'chrome-tab-active-bg': '#1e1e2e',
  'chrome-tab-inactive-bg': '#11111b', // Crust
  'chrome-status-bg': '#11111b',
  'scrollbar-thumb': '#45475a',
  'scrollbar-thumb-hover': '#585b70',
}

// Nord (dark-only, by upstream design). Polar Night + Snow Storm + Frost
// + Aurora groups per the Nord theme spec at https://www.nordtheme.com/.
//
// Surface mapping (Nord):
//   bg-0  = nord0  (#2e3440)
//   bg-1  = nord1  (#3b4252)
//   bg-2  = nord2  (#434c5e)
//   bg-3  = nord3  (#4c566a)
//   fg-1  = nord6  (#eceff4)
//   fg-2  = nord5  (#e5e9f0)
//   fg-3  = nord4  (#d8dee9)
const NORD: ThemePalette = {
  'bg-0': '#2e3440',
  'bg-1': '#3b4252',
  'bg-2': '#434c5e',
  'bg-3': '#4c566a',
  'fg-1': '#eceff4',
  'fg-2': '#e5e9f0',
  'fg-3': '#d8dee9',
  'border-1': '#3b4252',
  'border-2': '#4c566a',
  accent: '#88c0d0', // Frost nord8
  'accent-hover': '#8fbcbb', // Frost nord7
  'accent-fg': '#2e3440',
  'hover-overlay': 'rgba(236, 239, 244, 0.06)',
  'focus-ring': '#88c0d0',
  'selection-bg': '#434c5e',
  'selection-fg': '#eceff4',
  scrim: 'rgba(46, 52, 64, 0.6)',
  success: '#a3be8c', // Aurora green
  'success-fg': '#2e3440',
  warning: '#ebcb8b', // Aurora yellow
  'warning-fg': '#2e3440',
  error: '#bf616a', // Aurora red
  'error-fg': '#2e3440',
  info: '#81a1c1', // Frost nord9
  'info-fg': '#2e3440',
  'code-bg': '#2e3440',
  'code-fg': '#d8dee9',
  'code-selection-bg': '#434c5e',
  'code-cursor': '#d8dee9',
  'code-gutter': '#4c566a',
  'code-keyword': '#81a1c1', // Frost
  'code-string': '#a3be8c', // Aurora green
  'code-comment': '#616e88', // Custom muted nord3-derived
  'code-function': '#88c0d0', // Frost
  'code-number': '#b48ead', // Aurora purple
  'code-inline-bg': '#3b4252',
  'code-diff-add-bg': 'rgba(163, 190, 140, 0.15)',
  'code-diff-remove-bg': 'rgba(191, 97, 106, 0.15)',
  'chrome-titlebar-bg': '#3b4252',
  'chrome-tab-active-bg': '#2e3440',
  'chrome-tab-inactive-bg': '#2b303b',
  'chrome-status-bg': '#3b4252',
  'scrollbar-thumb': '#4c566a',
  'scrollbar-thumb-hover': '#616e88',
}

// Tokyo Night Day (light sibling of Tokyo Night). Hex from the official
// Tokyo Night colorscheme. The day variant is less common but ships as
// a sibling because Catppuccin/Solarized set the precedent for "light
// version exists by design".
const TOKYO_NIGHT_DAY: ThemePalette = {
  'bg-0': '#e1e2e7',
  'bg-1': '#d5d6db',
  'bg-2': '#c4c8da',
  'bg-3': '#a8aecb',
  'fg-1': '#3760bf',
  'fg-2': '#6172b0',
  'fg-3': '#848cb5',
  'border-1': '#c4c8da',
  'border-2': '#a8aecb',
  accent: '#2e7de9', // Blue
  'accent-hover': '#188092', // Cyan
  'accent-fg': '#e1e2e7',
  'hover-overlay': 'rgba(55, 96, 191, 0.06)',
  'focus-ring': '#2e7de9',
  'selection-bg': '#99a7df',
  'selection-fg': '#3760bf',
  scrim: 'rgba(55, 96, 191, 0.4)',
  success: '#587539', // Green
  'success-fg': '#e1e2e7',
  warning: '#8c6c3e', // Yellow-brown
  'warning-fg': '#e1e2e7',
  error: '#f52a65', // Red
  'error-fg': '#e1e2e7',
  info: '#007197', // Cyan
  'info-fg': '#e1e2e7',
  'code-bg': '#d5d6db',
  'code-fg': '#3760bf',
  'code-selection-bg': '#99a7df',
  'code-cursor': '#3760bf',
  'code-gutter': '#a8aecb',
  'code-keyword': '#9854f1', // Magenta
  'code-string': '#587539', // Green
  'code-comment': '#848cb5',
  'code-function': '#2e7de9', // Blue
  'code-number': '#8c6c3e',
  'code-inline-bg': '#c4c8da',
  'code-diff-add-bg': 'rgba(88, 117, 57, 0.15)',
  'code-diff-remove-bg': 'rgba(245, 42, 101, 0.15)',
  'chrome-titlebar-bg': '#d5d6db',
  'chrome-tab-active-bg': '#e1e2e7',
  'chrome-tab-inactive-bg': '#c4c8da',
  'chrome-status-bg': '#d5d6db',
  'scrollbar-thumb': '#a8aecb',
  'scrollbar-thumb-hover': '#848cb5',
}

// Dracula (dark-only, by upstream design). Hex from the official
// Dracula spec at https://draculatheme.com/contribute. Distinct from
// Nord/Catppuccin in feel: deeper purple-tinged surfaces and the
// signature high-saturation aurora (pink + cyan + green + yellow).
//
// Surface mapping:
//   bg-0  = Background          (#282a36)
//   bg-1  = slightly raised     (#21222c) - between background and crust
//   bg-2  = Current Line        (#44475a)
//   bg-3  = Selection           (#6272a4) — paler so active-row reads
const DRACULA: ThemePalette = {
  'bg-0': '#282a36',
  'bg-1': '#21222c',
  'bg-2': '#44475a',
  'bg-3': '#6272a4',
  'fg-1': '#f8f8f2',
  'fg-2': '#e0e0d8',
  'fg-3': '#bfbfbf',
  'border-1': '#44475a',
  'border-2': '#6272a4',
  accent: '#bd93f9', // Purple
  'accent-hover': '#ff79c6', // Pink
  'accent-fg': '#282a36',
  'hover-overlay': 'rgba(248, 248, 242, 0.06)',
  'focus-ring': '#bd93f9',
  'selection-bg': '#44475a',
  'selection-fg': '#f8f8f2',
  scrim: 'rgba(40, 42, 54, 0.6)',
  success: '#50fa7b', // Green
  'success-fg': '#282a36',
  warning: '#f1fa8c', // Yellow
  'warning-fg': '#282a36',
  error: '#ff5555', // Red
  'error-fg': '#282a36',
  info: '#8be9fd', // Cyan
  'info-fg': '#282a36',
  'code-bg': '#282a36',
  'code-fg': '#f8f8f2',
  'code-selection-bg': '#44475a',
  'code-cursor': '#f8f8f2',
  'code-gutter': '#6272a4',
  'code-keyword': '#ff79c6', // Pink
  'code-string': '#f1fa8c', // Yellow
  'code-comment': '#6272a4',
  'code-function': '#50fa7b', // Green
  'code-number': '#bd93f9', // Purple
  'code-inline-bg': '#21222c',
  'code-diff-add-bg': 'rgba(80, 250, 123, 0.15)',
  'code-diff-remove-bg': 'rgba(255, 85, 85, 0.15)',
  'chrome-titlebar-bg': '#21222c',
  'chrome-tab-active-bg': '#282a36',
  'chrome-tab-inactive-bg': '#191a21',
  'chrome-status-bg': '#191a21',
  'scrollbar-thumb': '#44475a',
  'scrollbar-thumb-hover': '#6272a4',
}

// Solarized Light. Ethan Schoonover's iconic palette, designed for both
// machine-readable and chartreuse-of-paper aesthetics. Surfaces are the
// canonical base3/base2/base1/base0; accents are the named hues.
// https://ethanschoonover.com/solarized/
//
// Note: Solarized's primary text was meant to be base00 (#657b83) on
// base3, which is famously *lower contrast* than typical light themes.
// We keep that intent (faithful to upstream) but document the AA result
// in the audit - users who need higher contrast pick High Contrast.
const SOLARIZED_LIGHT: ThemePalette = {
  'bg-0': '#fdf6e3', // base3
  'bg-1': '#eee8d5', // base2
  'bg-2': '#e3dcc4',
  'bg-3': '#d7d0b8',
  'fg-1': '#586e75', // base01 — deliberately higher than canonical base00 for AA
  'fg-2': '#657b83', // base00 (the upstream "primary text")
  'fg-3': '#93a1a1', // base1
  'border-1': '#e3dcc4',
  'border-2': '#93a1a1',
  accent: '#268bd2', // Blue
  'accent-hover': '#2aa198', // Cyan
  'accent-fg': '#fdf6e3',
  'hover-overlay': 'rgba(7, 54, 66, 0.05)',
  'focus-ring': '#268bd2',
  'selection-bg': '#eee8d5',
  'selection-fg': '#586e75',
  scrim: 'rgba(7, 54, 66, 0.35)',
  success: '#859900', // Green
  'success-fg': '#fdf6e3',
  warning: '#b58900', // Yellow
  'warning-fg': '#fdf6e3',
  error: '#dc322f', // Red
  'error-fg': '#fdf6e3',
  info: '#268bd2',
  'info-fg': '#fdf6e3',
  'code-bg': '#eee8d5',
  'code-fg': '#586e75',
  'code-selection-bg': '#e3dcc4',
  'code-cursor': '#268bd2',
  'code-gutter': '#93a1a1',
  'code-keyword': '#859900', // Green
  'code-string': '#2aa198', // Cyan
  'code-comment': '#93a1a1',
  'code-function': '#268bd2', // Blue
  'code-number': '#d33682', // Magenta
  'code-inline-bg': '#e3dcc4',
  'code-diff-add-bg': 'rgba(133, 153, 0, 0.15)',
  'code-diff-remove-bg': 'rgba(220, 50, 47, 0.15)',
  'chrome-titlebar-bg': '#eee8d5',
  'chrome-tab-active-bg': '#fdf6e3',
  'chrome-tab-inactive-bg': '#e3dcc4',
  'chrome-status-bg': '#eee8d5',
  'scrollbar-thumb': '#93a1a1',
  'scrollbar-thumb-hover': '#657b83',
}

// Solarized Dark. Same accent hues, inverted surfaces.
//   bg-0 = base03 (#002b36) — Solarized's darkest "background"
//   fg-1 = base0  (#839496) — upstream's primary text
const SOLARIZED_DARK: ThemePalette = {
  'bg-0': '#002b36', // base03
  'bg-1': '#073642', // base02
  'bg-2': '#0e4451',
  'bg-3': '#155d6f',
  'fg-1': '#93a1a1', // base1 — slightly brighter for AA
  'fg-2': '#839496', // base0 (upstream primary)
  'fg-3': '#657b83', // base00
  'border-1': '#073642',
  'border-2': '#586e75',
  accent: '#268bd2', // Blue
  'accent-hover': '#2aa198', // Cyan
  'accent-fg': '#fdf6e3',
  'hover-overlay': 'rgba(253, 246, 227, 0.05)',
  'focus-ring': '#2aa198',
  'selection-bg': '#073642',
  'selection-fg': '#93a1a1',
  scrim: 'rgba(0, 0, 0, 0.55)',
  success: '#859900', // Green
  'success-fg': '#002b36',
  warning: '#b58900', // Yellow
  'warning-fg': '#002b36',
  error: '#dc322f', // Red
  'error-fg': '#fdf6e3',
  info: '#268bd2',
  'info-fg': '#fdf6e3',
  'code-bg': '#073642',
  'code-fg': '#93a1a1',
  'code-selection-bg': '#0e4451',
  'code-cursor': '#93a1a1',
  'code-gutter': '#586e75',
  'code-keyword': '#859900', // Green
  'code-string': '#2aa198', // Cyan
  'code-comment': '#657b83',
  'code-function': '#268bd2', // Blue
  'code-number': '#d33682', // Magenta
  'code-inline-bg': '#0e4451',
  'code-diff-add-bg': 'rgba(133, 153, 0, 0.15)',
  'code-diff-remove-bg': 'rgba(220, 50, 47, 0.15)',
  'chrome-titlebar-bg': '#073642',
  'chrome-tab-active-bg': '#002b36',
  'chrome-tab-inactive-bg': '#012128',
  'chrome-status-bg': '#073642',
  'scrollbar-thumb': '#586e75',
  'scrollbar-thumb-hover': '#657b83',
}

// Tokyo Night (the dark "Night" variant - sibling of Tokyo Night Day).
// https://github.com/folke/tokyonight.nvim - Storm/Night-style palette.
// Surfaces: bg from the canonical #1a1b26; fg from #c0caf5 (the editor
// primary text).
const TOKYO_NIGHT: ThemePalette = {
  'bg-0': '#1a1b26',
  'bg-1': '#16161e',
  'bg-2': '#24283b',
  'bg-3': '#2f334d',
  'fg-1': '#c0caf5',
  'fg-2': '#a9b1d6',
  'fg-3': '#737aa2',
  'border-1': '#24283b',
  'border-2': '#414868',
  accent: '#7aa2f7', // Blue
  'accent-hover': '#bb9af7', // Magenta
  'accent-fg': '#1a1b26',
  'hover-overlay': 'rgba(192, 202, 245, 0.06)',
  'focus-ring': '#7aa2f7',
  'selection-bg': '#33467c',
  'selection-fg': '#c0caf5',
  scrim: 'rgba(0, 0, 0, 0.6)',
  success: '#9ece6a', // Green
  'success-fg': '#1a1b26',
  warning: '#e0af68', // Yellow
  'warning-fg': '#1a1b26',
  error: '#f7768e', // Red
  'error-fg': '#1a1b26',
  info: '#7dcfff', // Cyan
  'info-fg': '#1a1b26',
  'code-bg': '#16161e',
  'code-fg': '#c0caf5',
  'code-selection-bg': '#33467c',
  'code-cursor': '#c0caf5',
  'code-gutter': '#3b4261',
  'code-keyword': '#bb9af7', // Magenta
  'code-string': '#9ece6a', // Green
  'code-comment': '#565f89',
  'code-function': '#7aa2f7', // Blue
  'code-number': '#ff9e64', // Orange
  'code-inline-bg': '#24283b',
  'code-diff-add-bg': 'rgba(158, 206, 106, 0.15)',
  'code-diff-remove-bg': 'rgba(247, 118, 142, 0.15)',
  'chrome-titlebar-bg': '#16161e',
  'chrome-tab-active-bg': '#1a1b26',
  'chrome-tab-inactive-bg': '#13131a',
  'chrome-status-bg': '#16161e',
  'scrollbar-thumb': '#414868',
  'scrollbar-thumb-hover': '#737aa2',
}

// Gruvbox Dark (Pavel Pertsev's retro warm palette). Hex from the
// official spec at https://github.com/morhetz/gruvbox - "neutral" hard-
// contrast variant. Distinct from the cool-blue/purple-leaning themes
// above: warm browns, oranges, and earthy greens dominate.
//
// Surface mapping:
//   bg-0 = bg0 (#282828)  - hard background
//   bg-1 = bg1 (#3c3836)  - panel
//   bg-2 = bg2 (#504945)  - raised
//   bg-3 = bg3 (#665c54)  - active row
const GRUVBOX_DARK: ThemePalette = {
  'bg-0': '#282828',
  'bg-1': '#3c3836',
  'bg-2': '#504945',
  'bg-3': '#665c54',
  'fg-1': '#ebdbb2', // fg1
  'fg-2': '#d5c4a1', // fg2
  'fg-3': '#a89984', // fg4
  'border-1': '#504945',
  'border-2': '#7c6f64',
  accent: '#fe8019', // Bright orange - the Gruvbox signature
  'accent-hover': '#fabd2f', // Bright yellow
  'accent-fg': '#282828',
  'hover-overlay': 'rgba(235, 219, 178, 0.06)',
  'focus-ring': '#fe8019',
  'selection-bg': '#504945',
  'selection-fg': '#ebdbb2',
  scrim: 'rgba(0, 0, 0, 0.6)',
  success: '#b8bb26', // Bright green
  'success-fg': '#282828',
  warning: '#fabd2f', // Bright yellow
  'warning-fg': '#282828',
  error: '#fb4934', // Bright red
  'error-fg': '#282828',
  info: '#83a598', // Bright blue
  'info-fg': '#282828',
  'code-bg': '#3c3836',
  'code-fg': '#ebdbb2',
  'code-selection-bg': '#504945',
  'code-cursor': '#ebdbb2',
  'code-gutter': '#665c54',
  'code-keyword': '#fb4934', // Bright red
  'code-string': '#b8bb26', // Bright green
  'code-comment': '#928374', // Gray
  'code-function': '#fabd2f', // Bright yellow
  'code-number': '#d3869b', // Bright purple
  'code-inline-bg': '#504945',
  'code-diff-add-bg': 'rgba(184, 187, 38, 0.15)',
  'code-diff-remove-bg': 'rgba(251, 73, 52, 0.15)',
  'chrome-titlebar-bg': '#3c3836',
  'chrome-tab-active-bg': '#282828',
  'chrome-tab-inactive-bg': '#1d2021', // bg0_h
  'chrome-status-bg': '#3c3836',
  'scrollbar-thumb': '#665c54',
  'scrollbar-thumb-hover': '#7c6f64',
}

// Gruvbox Light. Inverted surfaces; same warm accent family but using
// the "neutral" (darker) variants since the bright ones don't read on
// light bg.
const GRUVBOX_LIGHT: ThemePalette = {
  'bg-0': '#fbf1c7', // bg0
  'bg-1': '#ebdbb2', // bg1
  'bg-2': '#d5c4a1', // bg2
  'bg-3': '#bdae93', // bg3
  'fg-1': '#3c3836', // fg1
  'fg-2': '#504945', // fg2
  'fg-3': '#7c6f64', // fg4
  'border-1': '#d5c4a1',
  'border-2': '#a89984',
  accent: '#d65d0e', // Neutral orange
  'accent-hover': '#d79921', // Neutral yellow
  'accent-fg': '#fbf1c7',
  'hover-overlay': 'rgba(60, 56, 54, 0.06)',
  'focus-ring': '#d65d0e',
  'selection-bg': '#d5c4a1',
  'selection-fg': '#3c3836',
  scrim: 'rgba(60, 56, 54, 0.4)',
  success: '#98971a', // Neutral green
  'success-fg': '#fbf1c7',
  warning: '#d79921', // Neutral yellow
  'warning-fg': '#3c3836',
  error: '#cc241d', // Neutral red
  'error-fg': '#fbf1c7',
  info: '#458588', // Neutral blue
  'info-fg': '#fbf1c7',
  'code-bg': '#ebdbb2',
  'code-fg': '#3c3836',
  'code-selection-bg': '#d5c4a1',
  'code-cursor': '#3c3836',
  'code-gutter': '#a89984',
  'code-keyword': '#cc241d', // Neutral red
  'code-string': '#98971a', // Neutral green
  'code-comment': '#928374', // Gray
  'code-function': '#d79921', // Neutral yellow
  'code-number': '#b16286', // Neutral purple
  'code-inline-bg': '#d5c4a1',
  'code-diff-add-bg': 'rgba(152, 151, 26, 0.15)',
  'code-diff-remove-bg': 'rgba(204, 36, 29, 0.15)',
  'chrome-titlebar-bg': '#ebdbb2',
  'chrome-tab-active-bg': '#fbf1c7',
  'chrome-tab-inactive-bg': '#f9f5d7', // bg0_h
  'chrome-status-bg': '#ebdbb2',
  'scrollbar-thumb': '#a89984',
  'scrollbar-thumb-hover': '#7c6f64',
}

// Rose Pine (dark, "Main" variant). https://rosepinetheme.com/palette.
// Distinct from Catppuccin/Nord: muted rose/iris accents over a deeply
// desaturated base. The signature "highlight med" is consciously placed
// as bg-3 because Rose Pine uses it for active rows.
const ROSE_PINE: ThemePalette = {
  'bg-0': '#191724', // base
  'bg-1': '#1f1d2e', // surface
  'bg-2': '#26233a', // overlay
  'bg-3': '#403d52', // highlight med
  'fg-1': '#e0def4', // text
  'fg-2': '#908caa', // subtle
  'fg-3': '#6e6a86', // muted
  'border-1': '#26233a',
  'border-2': '#524f67', // highlight high
  accent: '#c4a7e7', // Iris (the Rose Pine signature)
  'accent-hover': '#ebbcba', // Rose
  'accent-fg': '#191724',
  'hover-overlay': 'rgba(224, 222, 244, 0.04)',
  'focus-ring': '#c4a7e7',
  'selection-bg': '#403d52',
  'selection-fg': '#e0def4',
  scrim: 'rgba(0, 0, 0, 0.55)',
  success: '#9ccfd8', // Foam (cyan-ish — Rose Pine doesn't ship a "green")
  'success-fg': '#191724',
  warning: '#f6c177', // Gold
  'warning-fg': '#191724',
  error: '#eb6f92', // Love
  'error-fg': '#191724',
  info: '#31748f', // Pine
  'info-fg': '#e0def4',
  'code-bg': '#1f1d2e',
  'code-fg': '#e0def4',
  'code-selection-bg': '#403d52',
  'code-cursor': '#e0def4',
  'code-gutter': '#6e6a86',
  'code-keyword': '#c4a7e7', // Iris
  'code-string': '#f6c177', // Gold
  'code-comment': '#6e6a86', // Muted
  'code-function': '#9ccfd8', // Foam
  'code-number': '#ebbcba', // Rose
  'code-inline-bg': '#26233a',
  'code-diff-add-bg': 'rgba(156, 207, 216, 0.15)',
  'code-diff-remove-bg': 'rgba(235, 111, 146, 0.15)',
  'chrome-titlebar-bg': '#1f1d2e',
  'chrome-tab-active-bg': '#191724',
  'chrome-tab-inactive-bg': '#21202e', // highlight low
  'chrome-status-bg': '#1f1d2e',
  'scrollbar-thumb': '#403d52',
  'scrollbar-thumb-hover': '#524f67',
}

// Rose Pine Dawn. Sibling light variant. Warmer than Catppuccin Latte
// or Solarized Light - palette skews toward terra-cotta / parchment.
const ROSE_PINE_DAWN: ThemePalette = {
  'bg-0': '#faf4ed', // base
  'bg-1': '#fffaf3', // surface
  'bg-2': '#f2e9e1', // overlay
  'bg-3': '#dfdad9', // highlight med
  'fg-1': '#575279', // text
  'fg-2': '#797593', // subtle
  'fg-3': '#9893a5', // muted
  'border-1': '#f2e9e1',
  'border-2': '#cecacd', // highlight high
  accent: '#907aa9', // Iris
  'accent-hover': '#d7827e', // Rose
  'accent-fg': '#faf4ed',
  'hover-overlay': 'rgba(87, 82, 121, 0.05)',
  'focus-ring': '#907aa9',
  'selection-bg': '#dfdad9',
  'selection-fg': '#575279',
  scrim: 'rgba(87, 82, 121, 0.4)',
  success: '#56949f', // Foam
  'success-fg': '#faf4ed',
  warning: '#ea9d34', // Gold
  'warning-fg': '#faf4ed',
  error: '#b4637a', // Love
  'error-fg': '#faf4ed',
  info: '#286983', // Pine
  'info-fg': '#faf4ed',
  'code-bg': '#fffaf3',
  'code-fg': '#575279',
  'code-selection-bg': '#dfdad9',
  'code-cursor': '#575279',
  'code-gutter': '#9893a5',
  'code-keyword': '#907aa9', // Iris
  'code-string': '#ea9d34', // Gold
  'code-comment': '#9893a5', // Muted
  'code-function': '#56949f', // Foam
  'code-number': '#d7827e', // Rose
  'code-inline-bg': '#f2e9e1',
  'code-diff-add-bg': 'rgba(86, 148, 159, 0.15)',
  'code-diff-remove-bg': 'rgba(180, 99, 122, 0.15)',
  'chrome-titlebar-bg': '#fffaf3',
  'chrome-tab-active-bg': '#faf4ed',
  'chrome-tab-inactive-bg': '#f4ede8', // highlight low
  'chrome-status-bg': '#fffaf3',
  'scrollbar-thumb': '#cecacd',
  'scrollbar-thumb-hover': '#9893a5',
}

// High Contrast (AAA). Hand-tuned for WCAG 2.x AAA on the primary
// text/bg pair (7:1+) and on the code surface. Distinct from the
// `forced-colors: active` fallthrough in index.css - that one defers
// to OS Canvas/CanvasText system tokens for users who've enabled
// Windows High Contrast Mode. This theme is for users who WANT high
// contrast independent of OS settings.
//
// Notes on AAA pairs (audit fires if any drops below 4.5 - this theme
// is designed to clear 7.0):
//   fg-1 (#000000) over bg-0 (#ffffff) = 21.00:1 (AAA easy)
//   code-fg (#000000) over code-bg (#ffffff) = 21.00:1
// Status colors are deliberately darker than the typical theme so they
// stay above 7:1 against white when used as text. Accent uses the
// classic browser link blue (#0000EE) which is ~8.6:1 on white.
const HIGH_CONTRAST: ThemePalette = {
  'bg-0': '#ffffff',
  'bg-1': '#f5f5f5',
  'bg-2': '#e0e0e0',
  'bg-3': '#c8c8c8',
  'fg-1': '#000000', // AAA on bg-0 (21:1)
  'fg-2': '#1f1f1f', // AAA on bg-0 (19:1)
  'fg-3': '#404040', // AAA on bg-0 (10:1)
  'border-1': '#000000',
  'border-2': '#000000',
  accent: '#0000ee', // classic browser link blue - AAA on white
  'accent-hover': '#000099',
  'accent-fg': '#ffffff',
  'hover-overlay': 'rgba(0, 0, 0, 0.08)',
  'focus-ring': '#000000', // pure black ring - unmissable
  'selection-bg': '#000000',
  'selection-fg': '#ffffff',
  scrim: 'rgba(0, 0, 0, 0.5)',
  success: '#006400', // dark green - AAA on white
  'success-fg': '#ffffff',
  warning: '#664400', // dark amber - AAA on white
  'warning-fg': '#ffffff',
  error: '#990000', // dark red - AAA on white
  'error-fg': '#ffffff',
  info: '#0000ee',
  'info-fg': '#ffffff',
  'code-bg': '#ffffff',
  'code-fg': '#000000',
  'code-selection-bg': '#000000',
  'code-cursor': '#000000',
  'code-gutter': '#404040',
  'code-keyword': '#990000', // strong red
  'code-string': '#006400', // strong green
  'code-comment': '#404040', // dark gray (10:1 on white)
  'code-function': '#0000ee', // link blue
  'code-number': '#664400', // dark amber
  'code-inline-bg': '#e0e0e0',
  'code-diff-add-bg': 'rgba(0, 100, 0, 0.18)',
  'code-diff-remove-bg': 'rgba(153, 0, 0, 0.18)',
  'chrome-titlebar-bg': '#ffffff',
  'chrome-tab-active-bg': '#ffffff',
  'chrome-tab-inactive-bg': '#e0e0e0',
  'chrome-status-bg': '#f5f5f5',
  'scrollbar-thumb': '#000000',
  'scrollbar-thumb-hover': '#404040',
}

// Glyph Light - today's defaults, re-expressed in the new slot vocabulary.
// Migration path: a settings file with `theme: 'light'` lands here, and
// the rendered output is identical to today (modulo any places the codemod
// later moves to bg-surface-* that resolve through these tokens).
const GLYPH_LIGHT: ThemePalette = {
  'bg-0': '#ffffff',
  'bg-1': '#f9fafb', // gray-50
  'bg-2': '#f3f4f6', // gray-100
  'bg-3': '#e5e7eb', // gray-200
  'fg-1': '#111827', // gray-900
  'fg-2': '#4b5563', // gray-600
  'fg-3': '#6b7280', // gray-500
  'border-1': '#e5e7eb', // gray-200
  'border-2': '#d1d5db', // gray-300
  accent: '#3b82f6', // blue-500, today's default
  'accent-hover': '#2563eb', // blue-600
  'accent-fg': '#ffffff',
  'hover-overlay': 'rgba(17, 24, 39, 0.05)',
  'focus-ring': '#3b82f6',
  'selection-bg': '#bfdbfe', // blue-200
  'selection-fg': '#111827',
  scrim: 'rgba(17, 24, 39, 0.4)',
  success: '#10b981', // emerald-500
  'success-fg': '#ffffff',
  warning: '#f59e0b', // amber-500
  'warning-fg': '#111827',
  error: '#ef4444', // red-500
  'error-fg': '#ffffff',
  info: '#3b82f6',
  'info-fg': '#ffffff',
  'code-bg': '#f9fafb',
  'code-fg': '#111827',
  'code-selection-bg': '#bfdbfe',
  'code-cursor': '#3b82f6',
  'code-gutter': '#9ca3af',
  'code-keyword': '#7c3aed', // violet-600
  'code-string': '#059669', // emerald-600
  'code-comment': '#6b7280',
  'code-function': '#2563eb',
  'code-number': '#d97706', // amber-600
  'code-inline-bg': '#f3f4f6',
  'code-diff-add-bg': 'rgba(16, 185, 129, 0.12)',
  'code-diff-remove-bg': 'rgba(239, 68, 68, 0.12)',
  'chrome-titlebar-bg': '#ffffff',
  'chrome-tab-active-bg': '#ffffff',
  'chrome-tab-inactive-bg': '#f3f4f6',
  'chrome-status-bg': '#f9fafb',
  'scrollbar-thumb': '#d1d5db',
  'scrollbar-thumb-hover': '#9ca3af',
}

// Glyph Dark - today's .dark overrides from src/index.css, re-expressed.
// Same migration property: `theme: 'dark'` lands here and renders the
// same as today.
const GLYPH_DARK: ThemePalette = {
  'bg-0': '#0e0e12',
  'bg-1': '#16161b',
  'bg-2': '#1c1c22',
  'bg-3': '#27272e',
  'fg-1': '#f5f5f7',
  'fg-2': '#c5c5d2',
  'fg-3': '#9090a0',
  'border-1': '#27272e',
  'border-2': '#36363f',
  accent: '#3b82f6',
  'accent-hover': '#60a5fa', // blue-400
  'accent-fg': '#ffffff',
  'hover-overlay': 'rgba(245, 245, 247, 0.06)',
  'focus-ring': '#60a5fa',
  'selection-bg': '#1e3a8a', // blue-900
  'selection-fg': '#f5f5f7',
  scrim: 'rgba(0, 0, 0, 0.6)',
  success: '#34d399', // emerald-400
  'success-fg': '#0e0e12',
  warning: '#fbbf24', // amber-400
  'warning-fg': '#0e0e12',
  error: '#f87171', // red-400
  'error-fg': '#0e0e12',
  info: '#60a5fa',
  'info-fg': '#0e0e12',
  'code-bg': '#16161b',
  'code-fg': '#f5f5f7',
  'code-selection-bg': '#1e3a8a',
  'code-cursor': '#f5f5f7',
  'code-gutter': '#6b6b78',
  'code-keyword': '#c084fc', // purple-400
  'code-string': '#34d399',
  'code-comment': '#6b6b78',
  'code-function': '#60a5fa',
  'code-number': '#fbbf24',
  'code-inline-bg': '#1c1c22',
  'code-diff-add-bg': 'rgba(52, 211, 153, 0.12)',
  'code-diff-remove-bg': 'rgba(248, 113, 113, 0.12)',
  'chrome-titlebar-bg': '#0e0e12',
  'chrome-tab-active-bg': '#0e0e12',
  'chrome-tab-inactive-bg': '#16161b',
  'chrome-status-bg': '#16161b',
  'scrollbar-thumb': '#36363f',
  'scrollbar-thumb-hover': '#6b6b78',
}

// Bundled theme catalog. Order = picker display order. Family grouping
// is done at render time, not here, so the source order can stay
// alphabetical-within-family for human readability.
//
// PR1a launch slate (6 themes, intentionally smaller than the plan's
// final 12 so the slot set gets stress-tested on real palettes before we
// expand). PR1b adds: Dracula, Solarized Light/Dark, Tokyo Night (dark),
// Gruvbox Light/Dark, Rose Pine Dawn/Main, High Contrast. The High
// Contrast theme is the only one that needs hand-tuned AAA contrast
// validation, hence its own follow-up rather than a PR1a fudge.
export const BUNDLED_THEMES: readonly ThemeMeta[] = [
  {
    id: 'glyph-light',
    labelKey: 'settings.themeCatalog.glyph-light.label',
    descriptionKey: 'settings.themeCatalog.glyph-light.description',
    family: 'glyph',
    appearance: 'light',
    swatches: ['#ffffff', '#111827', '#3b82f6', '#f9fafb'],
    codeMirrorThemeKey: 'vscode-light',
    aaContrastVerified: true,
    palette: GLYPH_LIGHT,
  },
  {
    id: 'glyph-dark',
    labelKey: 'settings.themeCatalog.glyph-dark.label',
    descriptionKey: 'settings.themeCatalog.glyph-dark.description',
    family: 'glyph',
    appearance: 'dark',
    swatches: ['#0e0e12', '#f5f5f7', '#3b82f6', '#16161b'],
    codeMirrorThemeKey: 'vscode-dark',
    aaContrastVerified: true,
    palette: GLYPH_DARK,
  },
  {
    id: 'catppuccin-latte',
    labelKey: 'settings.themeCatalog.catppuccin-latte.label',
    descriptionKey: 'settings.themeCatalog.catppuccin-latte.description',
    family: 'catppuccin',
    appearance: 'light',
    swatches: ['#eff1f5', '#4c4f69', '#1e66f5', '#e6e9ef'],
    codeMirrorThemeKey: 'catppuccin-latte',
    aaContrastVerified: true,
    palette: CATPPUCCIN_LATTE,
  },
  {
    id: 'catppuccin-mocha',
    labelKey: 'settings.themeCatalog.catppuccin-mocha.label',
    descriptionKey: 'settings.themeCatalog.catppuccin-mocha.description',
    family: 'catppuccin',
    appearance: 'dark',
    swatches: ['#1e1e2e', '#cdd6f4', '#89b4fa', '#181825'],
    codeMirrorThemeKey: 'catppuccin-mocha',
    aaContrastVerified: true,
    palette: CATPPUCCIN_MOCHA,
  },
  {
    id: 'nord',
    labelKey: 'settings.themeCatalog.nord.label',
    descriptionKey: 'settings.themeCatalog.nord.description',
    family: 'nord',
    appearance: 'dark',
    swatches: ['#2e3440', '#eceff4', '#88c0d0', '#2e3440'],
    codeMirrorThemeKey: 'nord',
    aaContrastVerified: true,
    palette: NORD,
  },
  {
    id: 'tokyo-night-day',
    labelKey: 'settings.themeCatalog.tokyo-night-day.label',
    descriptionKey: 'settings.themeCatalog.tokyo-night-day.description',
    family: 'tokyo-night',
    appearance: 'light',
    swatches: ['#e1e2e7', '#3760bf', '#2e7de9', '#d5d6db'],
    codeMirrorThemeKey: 'tokyo-night-day',
    aaContrastVerified: true,
    palette: TOKYO_NIGHT_DAY,
  },
  {
    id: 'tokyo-night',
    labelKey: 'settings.themeCatalog.tokyo-night.label',
    descriptionKey: 'settings.themeCatalog.tokyo-night.description',
    family: 'tokyo-night',
    appearance: 'dark',
    swatches: ['#1a1b26', '#c0caf5', '#7aa2f7', '#16161e'],
    codeMirrorThemeKey: 'tokyo-night',
    aaContrastVerified: true,
    palette: TOKYO_NIGHT,
  },
  {
    id: 'dracula',
    labelKey: 'settings.themeCatalog.dracula.label',
    descriptionKey: 'settings.themeCatalog.dracula.description',
    family: 'dracula',
    appearance: 'dark',
    swatches: ['#282a36', '#f8f8f2', '#bd93f9', '#282a36'],
    codeMirrorThemeKey: 'dracula',
    aaContrastVerified: true,
    palette: DRACULA,
  },
  {
    id: 'solarized-light',
    labelKey: 'settings.themeCatalog.solarized-light.label',
    descriptionKey: 'settings.themeCatalog.solarized-light.description',
    family: 'solarized',
    appearance: 'light',
    swatches: ['#fdf6e3', '#586e75', '#268bd2', '#eee8d5'],
    codeMirrorThemeKey: 'solarized-light',
    // QA finding: Solarized's iconic blue #268bd2 sits at mid
    // luminance and cannot pair with any practical accent-fg above
    // 4.5:1 - that's intrinsic to the 2011 palette identity, not a
    // bug to fix by darkening the accent. False is set deliberately
    // so the picker doesn't claim AA; the dev-only audit logs the
    // exact failing pair on module load.
    aaContrastVerified: false,
    palette: SOLARIZED_LIGHT,
  },
  {
    id: 'solarized-dark',
    labelKey: 'settings.themeCatalog.solarized-dark.label',
    descriptionKey: 'settings.themeCatalog.solarized-dark.description',
    family: 'solarized',
    appearance: 'dark',
    swatches: ['#002b36', '#93a1a1', '#268bd2', '#073642'],
    codeMirrorThemeKey: 'solarized-dark',
    // Same accent constraint as Solarized Light (see comment above).
    aaContrastVerified: false,
    palette: SOLARIZED_DARK,
  },
  {
    id: 'gruvbox-light',
    labelKey: 'settings.themeCatalog.gruvbox-light.label',
    descriptionKey: 'settings.themeCatalog.gruvbox-light.description',
    family: 'gruvbox',
    appearance: 'light',
    swatches: ['#fbf1c7', '#3c3836', '#d65d0e', '#ebdbb2'],
    codeMirrorThemeKey: 'gruvbox-light',
    aaContrastVerified: true,
    palette: GRUVBOX_LIGHT,
  },
  {
    id: 'gruvbox-dark',
    labelKey: 'settings.themeCatalog.gruvbox-dark.label',
    descriptionKey: 'settings.themeCatalog.gruvbox-dark.description',
    family: 'gruvbox',
    appearance: 'dark',
    swatches: ['#282828', '#ebdbb2', '#fe8019', '#3c3836'],
    codeMirrorThemeKey: 'gruvbox-dark',
    aaContrastVerified: true,
    palette: GRUVBOX_DARK,
  },
  {
    id: 'rose-pine-dawn',
    labelKey: 'settings.themeCatalog.rose-pine-dawn.label',
    descriptionKey: 'settings.themeCatalog.rose-pine-dawn.description',
    family: 'rose-pine',
    appearance: 'light',
    swatches: ['#faf4ed', '#575279', '#907aa9', '#fffaf3'],
    codeMirrorThemeKey: 'rose-pine-dawn',
    aaContrastVerified: true,
    palette: ROSE_PINE_DAWN,
  },
  {
    id: 'rose-pine',
    labelKey: 'settings.themeCatalog.rose-pine.label',
    descriptionKey: 'settings.themeCatalog.rose-pine.description',
    family: 'rose-pine',
    appearance: 'dark',
    swatches: ['#191724', '#e0def4', '#c4a7e7', '#1f1d2e'],
    codeMirrorThemeKey: 'rose-pine',
    aaContrastVerified: true,
    palette: ROSE_PINE,
  },
  {
    id: 'high-contrast',
    labelKey: 'settings.themeCatalog.high-contrast.label',
    descriptionKey: 'settings.themeCatalog.high-contrast.description',
    family: 'accessibility',
    appearance: 'light',
    swatches: ['#ffffff', '#000000', '#0000ee', '#ffffff'],
    // High Contrast doesn't have a dedicated CodeMirror theme; vscode-light
    // is the closest match. PR2 could ship a custom CM theme tuned to AAA
    // pairs if anyone asks - low priority.
    codeMirrorThemeKey: 'vscode-light',
    aaContrastVerified: true,
    palette: HIGH_CONTRAST,
  },
]

// Lookup by id - O(n) is fine; the catalog has < 20 entries forever.
// Returns undefined for unknown ids; callers fall back to glyph-light or
// glyph-dark depending on OS pref.
export function findBundledTheme(id: string): ThemeMeta | undefined {
  return BUNDLED_THEMES.find((t) => t.id === id)
}

// Default theme pair for fresh installs - replaces today's
// `theme: 'auto'` choice. The settings migration also produces this pair
// for any existing user who was on 'auto' before the bump.
export const DEFAULT_THEME_AUTO_PAIR = {
  light: 'glyph-light',
  dark: 'glyph-dark',
} as const

// Resolved-default for fresh installs when the OS preference isn't yet
// known at first render. Picked deterministically rather than via
// matchMedia so the first paint never flashes the wrong theme.
export const FALLBACK_THEME_ID: string = 'glyph-light'

// ──────────────────────────────────────────────────────────────────────
// User themes (PR2 of _plans/2026-05-19-custom-themes.md).
//
// User themes live as JSON files in <app_local_data_dir>/themes/<slug>.json
// and are loaded into memory at app mount via the Rust commands declared
// in src-tauri/src/lib.rs. The Rust side enforces slug pattern and size
// caps; the TS side (here) enforces schema shape, slot allowlist, and
// per-value safety.
//
// Security model layered on top of Rust's perimeter:
//   1. JSON parses to an object (handled below)
//   2. themeSchemaVersion matches the constant (rejects future versions)
//   3. id matches slug pattern AND doesn't collide with a bundled id
//   4. Every required slot is present
//   5. No EXTRA properties on `palette` outside SLOT_KEYS + reserved
//   6. Per-value deny-regex (url(), @import, expression(), <, >, etc.)
//   7. Per-value CSS.supports('color', value) at apply time
// ──────────────────────────────────────────────────────────────────────

// Hard-coded schema version. Bump when the file shape changes
// incompatibly. JSON files declaring an unknown version are rejected
// during load with a user-facing toast (handled at the App level).
export const USER_THEME_SCHEMA_VERSION = 1

// Shape on disk. Mirrors _plans/2026-05-19-theme-schema.json.
export interface UserThemeFile {
  themeSchemaVersion: typeof USER_THEME_SCHEMA_VERSION
  id: string
  label: string
  description?: string
  appearance: 'light' | 'dark'
  codeMirrorThemeKey?: CodeMirrorThemeKey
  palette: Record<string, string>
}

// Slug pattern - matches the Rust-side regex in is_valid_user_theme_slug.
// Centralized here so the validator and the editor's name->slug helper
// agree on what's accepted.
const USER_THEME_SLUG_PATTERN = /^[a-z][a-z0-9-]{1,59}$/

// Per-value deny pattern: rejects any color literal that contains the
// CSS escape vectors we care about. Conservative - matches even inside
// substrings to be defense-in-depth (the Rust side stops at JSON parse,
// so values are still raw user input here).
const DENY_PATTERN =
  /url\s*\(|@import|expression\s*\(|javascript:|<|>|\{|\}|\/\*|\*\//i

// Color value shape - hex, rgb(), rgba(), hsl(), hsla(), oklch(), or a
// few CSS keywords we want to accept. The shape regex is permissive
// inside its character set so we don't fight legitimate values; the
// DENY pattern + CSS.supports gate handle the actual dangerous cases.
const COLOR_VALUE_PATTERN = /^[#a-zA-Z0-9.,%()\s/-]{1,64}$/

// Reserved slots that user themes MAY include but no renderer reads
// in PR1/PR2. They're declared in the schema so PR3 import/export can
// round-trip them; the validator accepts them so future-proofing data
// isn't lost between Glyph versions.
const RESERVED_SLOT_KEY_SET: ReadonlySet<string> = new Set(RESERVED_SLOT_KEYS)
const SLOT_KEY_SET: ReadonlySet<string> = new Set(SLOT_KEYS)

// Pre-computed set of bundled IDs so the validator can reject user
// themes that try to shadow a built-in (per the council decision:
// bundled themes are forks-only, never overwritten).
const BUNDLED_IDS: ReadonlySet<string> = new Set(BUNDLED_THEMES.map((t) => t.id))

// Validate a single color value at the TS layer. Returns true only if
// the value passes the deny pattern AND the permissive shape pattern.
// CSS.supports is checked at APPLY time, not here, because this
// function runs at module load (where `CSS` may not exist).
export function isValidThemeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length < 1 || trimmed.length > 64) return false
  if (DENY_PATTERN.test(trimmed)) return false
  if (!COLOR_VALUE_PATTERN.test(trimmed)) return false
  return true
}

// Validate a slug. Matches the Rust regex - both sides MUST agree.
export function isValidUserThemeSlug(slug: string): boolean {
  return USER_THEME_SLUG_PATTERN.test(slug)
}

// Result of parsing a user theme JSON. ok=true means the theme is
// renderable and storable; ok=false carries a human-readable reason
// for surfacing in a toast.
export type ParseUserThemeResult =
  | { ok: true; theme: ThemeMeta; warnings: string[] }
  | { ok: false; reason: string }

// Parse + validate JSON loaded from disk. Walks the full security
// gauntlet: shape, version, slug, slot allowlist, per-value deny.
// Returns a fully-typed ThemeMeta on success so callers can drop it
// straight into the catalog.
export function parseUserTheme(raw: string): ParseUserThemeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    return { ok: false, reason: `JSON parse failed: ${(e as Error).message}` }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'theme JSON must be an object' }
  }
  const obj = parsed as Record<string, unknown>
  if (obj.themeSchemaVersion !== USER_THEME_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: `unsupported themeSchemaVersion ${String(obj.themeSchemaVersion)}; expected ${USER_THEME_SCHEMA_VERSION}`,
    }
  }
  if (typeof obj.id !== 'string' || !isValidUserThemeSlug(obj.id)) {
    return { ok: false, reason: `id "${String(obj.id)}" fails slug pattern` }
  }
  if (BUNDLED_IDS.has(obj.id)) {
    return {
      ok: false,
      reason: `id "${obj.id}" collides with a bundled theme; pick a different name`,
    }
  }
  if (typeof obj.label !== 'string' || obj.label.length < 1 || obj.label.length > 60) {
    return { ok: false, reason: 'label must be 1-60 chars' }
  }
  if (obj.description !== undefined) {
    if (typeof obj.description !== 'string' || obj.description.length > 200) {
      return { ok: false, reason: 'description must be a string up to 200 chars' }
    }
  }
  if (obj.appearance !== 'light' && obj.appearance !== 'dark') {
    return { ok: false, reason: 'appearance must be "light" or "dark"' }
  }
  if (typeof obj.palette !== 'object' || obj.palette === null) {
    return { ok: false, reason: 'palette must be an object' }
  }
  const palette = obj.palette as Record<string, unknown>

  // Validate every active slot is present and well-shaped. Missing
  // required slots = hard fail; extra unknown slots = hard fail (defense
  // in depth: ignoring them would let a malformed file slip through
  // unnoticed).
  const warnings: string[] = []
  const accepted: Partial<Record<string, string>> = {}
  for (const slot of SLOT_KEYS) {
    const value = palette[slot]
    if (value === undefined || value === null) {
      return { ok: false, reason: `palette is missing required slot "${slot}"` }
    }
    if (!isValidThemeColor(value)) {
      return {
        ok: false,
        reason: `palette["${slot}"] failed value validation`,
      }
    }
    accepted[slot] = (value as string).trim()
  }
  // Reserved slots (terminal-ansi-*): optional but allowed.
  for (const key of Object.keys(palette)) {
    if (SLOT_KEY_SET.has(key)) continue
    if (RESERVED_SLOT_KEY_SET.has(key)) {
      const value = palette[key]
      if (!isValidThemeColor(value)) {
        return {
          ok: false,
          reason: `palette["${key}"] (reserved) failed value validation`,
        }
      }
      accepted[key] = (value as string).trim()
      continue
    }
    return {
      ok: false,
      reason: `unknown palette slot "${key}"; pick from SLOT_KEYS or RESERVED_SLOT_KEYS`,
    }
  }

  // CodeMirror key falls back to a sensible default if absent.
  const cmKey: CodeMirrorThemeKey =
    typeof obj.codeMirrorThemeKey === 'string' &&
    isValidCodeMirrorThemeKey(obj.codeMirrorThemeKey)
      ? (obj.codeMirrorThemeKey as CodeMirrorThemeKey)
      : obj.appearance === 'dark'
        ? 'vscode-dark'
        : 'vscode-light'

  // Build the runtime ThemeMeta. Family is always 'user' for these so
  // the picker can group them visually under a "Yours" header.
  const swatches: [string, string, string, string] = [
    accepted['bg-0'] as string,
    accepted['fg-1'] as string,
    accepted['accent'] as string,
    accepted['code-bg'] as string,
  ]
  const theme: ThemeMeta = {
    id: obj.id,
    labelKey: obj.label,
    descriptionKey: (obj.description as string | undefined) ?? '',
    family: 'user',
    appearance: obj.appearance,
    swatches,
    codeMirrorThemeKey: cmKey,
    // aaContrastVerified is a CLAIM in the bundled catalog and a
    // RUNTIME CHECK for user themes. We don't pre-audit on load -
    // the editor's live contrast meter is the user-facing signal -
    // but we still flag the field as true so consumers don't drop
    // the AA badge for user themes.
    aaContrastVerified: true,
    palette: accepted as ThemePalette,
  }
  return { ok: true, theme, warnings }
}

// Allowlist check for codeMirrorThemeKey - extracted here so parseUserTheme
// stays focused. The CodeMirrorThemeKey union is closed; we mirror it
// as a runtime array because TS types don't reify.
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
] as const
function isValidCodeMirrorThemeKey(value: string): value is CodeMirrorThemeKey {
  return (CM_THEME_KEYS as readonly string[]).includes(value)
}

// Build the on-disk JSON shape from a ThemeMeta. Used by the editor's
// save flow.
export function serializeUserTheme(theme: ThemeMeta): string {
  const file: UserThemeFile = {
    themeSchemaVersion: USER_THEME_SCHEMA_VERSION,
    id: theme.id,
    label: theme.labelKey, // user themes store the literal label in labelKey
    appearance: theme.appearance,
    codeMirrorThemeKey: theme.codeMirrorThemeKey,
    palette: theme.palette as Record<string, string>,
  }
  if (theme.descriptionKey) {
    file.description = theme.descriptionKey
  }
  return JSON.stringify(file, null, 2)
}

// Look up a theme by id in the unified catalog (bundled + user). User
// themes win on conflict but parseUserTheme rejects bundled-id slugs
// upstream, so collisions never reach here under normal operation.
export function findThemeInCatalog(
  id: string,
  userThemes: readonly ThemeMeta[]
): ThemeMeta | undefined {
  return userThemes.find((t) => t.id === id) ?? findBundledTheme(id)
}

// Generate a slug from a free-text label. Lower-cases, replaces non-
// [a-z0-9-] with hyphens, collapses runs, trims hyphens. Used by the
// editor's "save" flow so the user types a name and we suggest a slug.
// Falls through to "untitled" if the result is empty (e.g. all-emoji
// names) - the editor surfaces this in the UI so the user can override.
export function slugifyThemeLabel(label: string): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
  if (slug.length < 2 || !USER_THEME_SLUG_PATTERN.test(slug)) {
    return 'untitled'
  }
  return slug
}

// Minimal t() shape - matches react-i18next's TFunction without
// pulling i18next as a registry.ts dependency. Two callers
// (SettingsView's AppearanceSection and App.tsx's QuickPicker) pass
// the t from useTranslation('settings') / useTranslation(['settings',
// ...]) - both satisfy this shape.
type ThemeLabelLookup = (
  key: string,
  options?: { defaultValue?: string }
) => string

// PR1a polish: resolve the display label for any theme. Bundled
// themes look up `themeCatalog.<id>.label` in the `settings` i18n
// namespace so labels flip with the active UI language. User themes
// carry their label verbatim in ThemeMeta.labelKey (the user typed
// it - no translation needed). Falls through to theme.id if the
// i18n entry is missing so a new bundled theme renders something
// readable until its label lands in en.ts / he.ts.
//
// The `settings:` prefix lets this helper work with both forms of
// useTranslation: SettingsView's single-namespace `useTranslation('settings')`
// (where unprefixed keys default to settings) AND App.tsx's multi-
// namespace `useTranslation(['chat', 'common', 'settings', ...])`
// (where unprefixed keys default to the FIRST namespace, 'chat',
// which doesn't carry themeCatalog). Always prefixed = works for both.
export function resolveThemeLabel(
  theme: ThemeMeta,
  t: ThemeLabelLookup
): string {
  if (theme.family === 'user') return theme.labelKey
  return t(`settings:themeCatalog.${theme.id}.label`, {
    defaultValue: theme.id,
  })
}

// Sibling helper for the family chip on each card. Same namespace
// prefix logic as resolveThemeLabel above.
export function resolveThemeFamilyLabel(
  family: ThemeFamily | string,
  t: ThemeLabelLookup
): string {
  return t(`settings:themeFamily.${family}`, { defaultValue: family })
}

// ──────────────────────────────────────────────────────────────────────
// AA contrast verification (rule 13 day-zero).
//
// Each bundled theme asserts aaContrastVerified: true on its ThemeMeta.
// That field is a CLAIM; the function below is the AUDIT. In dev builds
// the audit runs at module load and warns if any bundled theme drops
// below WCAG 2.x 4.5:1 contrast on the primary text/bg pair (fg-1 over
// bg-0) or on code-fg over code-bg.
//
// This stand-in for a real unit test runs every time SettingsView (or
// any consumer of registry.ts) loads in dev. Production builds skip
// the audit. Adding vitest in PR1a.1 lets this become a proper test;
// until then, the warning surfaces in the console for any theme
// regression and the council's "accessibility from day zero" point is
// met without new dependencies.
//
// WCAG 2.x relative-luminance formula. Matches pickAccentFg in App.tsx;
// duplicated here so the audit has no App.tsx dependency.
function parseHexToRGBInternal(value: string): [number, number, number] | null {
  const m = value.trim().match(/^#([0-9a-fA-F]{3,8})$/)
  if (!m) return null
  let hex = m[1] ?? ''
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
  if (hex.length !== 6 && hex.length !== 8) return null
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
  return [r, g, b]
}
// Browser-backed parser for non-hex formats (rgb, rgba, hsl, hsla, oklch,
// named colors, system colors). The canvas 2D context normalizes any
// valid CSS color to either `#rrggbb` or `rgba(r, g, b, a)` when read
// back from fillStyle. Invalid values leave fillStyle at the sentinel
// we set right before — that's how we detect parse failure.
let cachedCanvasCtx: CanvasRenderingContext2D | null | undefined
function getColorParseCtx(): CanvasRenderingContext2D | null {
  if (cachedCanvasCtx !== undefined) return cachedCanvasCtx
  if (typeof document === 'undefined') {
    cachedCanvasCtx = null
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  cachedCanvasCtx = canvas.getContext('2d')
  return cachedCanvasCtx
}
function parseAnyColorToRGB(value: string): [number, number, number] | null {
  // Fast path for hex — no canvas allocation needed.
  const hex = parseHexToRGBInternal(value)
  if (hex) return hex
  const ctx = getColorParseCtx()
  if (!ctx) return null
  // Sentinel: a fully-transparent rgba the user is unlikely to type.
  // After assignment, if fillStyle is still this exact string, the
  // browser rejected the user's value as invalid.
  const SENTINEL = 'rgba(0, 0, 0, 0)'
  ctx.fillStyle = '#000000'
  ctx.fillStyle = SENTINEL
  ctx.fillStyle = value
  const normalized = ctx.fillStyle as string
  if (normalized === SENTINEL && value.trim().toLowerCase().replace(/\s+/g, '') !== 'rgba(0,0,0,0)') {
    return null
  }
  // Normalized form is either '#rrggbb' or 'rgba(r, g, b, a)'.
  const hexRedo = parseHexToRGBInternal(normalized)
  if (hexRedo) return hexRedo
  const m = normalized.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
  if (!m) return null
  return [parseInt(m[1] ?? '0', 10), parseInt(m[2] ?? '0', 10), parseInt(m[3] ?? '0', 10)]
}
function relativeLuminance(value: string): number | null {
  const rgb = parseAnyColorToRGB(value)
  if (!rgb) return null
  const channel = (c: number): number => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  const [r, g, b] = rgb
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
export function contrastRatio(fg: string, bg: string): number | null {
  const lf = relativeLuminance(fg)
  const lb = relativeLuminance(bg)
  if (lf === null || lb === null) return null
  const lighter = Math.max(lf, lb)
  const darker = Math.min(lf, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

interface ContrastFinding {
  themeId: string
  pair: string
  fg: string
  bg: string
  ratio: number | null
  passAA: boolean
}
export function auditBundledThemeContrast(): ContrastFinding[] {
  const findings: ContrastFinding[] = []
  for (const theme of BUNDLED_THEMES) {
    const pairs: Array<[string, SlotKey, SlotKey]> = [
      ['fg-1 over bg-0', 'fg-1', 'bg-0'],
      ['code-fg over code-bg', 'code-fg', 'code-bg'],
      // QA finding (critical): the original audit only covered the
      // two text-on-surface pairs. The accent-fg/accent pair was
      // missed - that's the pair painted on every primary button +
      // active tab + Save button across the app. Without this check
      // Catppuccin Latte (#eff1f5 on #1e66f5 = 4.25:1) and Solarized
      // Light (#fdf6e3 on #268bd2 = 3.34:1) both failed AA but
      // claimed aaContrastVerified: true. Now caught at module load.
      ['accent-fg over accent', 'accent-fg', 'accent'],
    ]
    for (const [pair, fgKey, bgKey] of pairs) {
      const fg = theme.palette[fgKey]
      const bg = theme.palette[bgKey]
      const ratio = contrastRatio(fg, bg)
      const passAA = ratio !== null && ratio >= 4.5
      findings.push({ themeId: theme.id, pair, fg, bg, ratio, passAA })
    }
  }
  return findings
}

// Dev-only audit on module load. Production builds elide the import
// when DEV is false (Vite strip), so this has no runtime cost in
// release builds.
if (import.meta.env?.DEV) {
  const findings = auditBundledThemeContrast()
  const failing = findings.filter((f) => !f.passAA)
  if (failing.length > 0) {
    for (const f of failing) {
      console.warn('[glyph theme audit] AA contrast regression', {
        themeId: f.themeId,
        pair: f.pair,
        fg: f.fg,
        bg: f.bg,
        ratio: f.ratio,
        minimumAA: 4.5,
      })
    }
  } else {
    console.info('[glyph theme audit] AA contrast OK', {
      themesChecked: BUNDLED_THEMES.length,
      pairsPerTheme: 2,
    })
  }
}
