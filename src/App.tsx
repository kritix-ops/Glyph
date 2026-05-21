import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactElement,
  type ReactNode,
} from 'react'
import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as openFileDialog, open, save } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getVersion as getAppVersion } from '@tauri-apps/api/app'
// Tauri's native menu API (Menu/MenuItem/PredefinedMenuItem) was removed
// once every right-click site migrated to the shared HTML ContextMenuShell
// - see _plans/2026-05-17-unified-context-menu.md. Re-import here only if
// reintroducing a native popup somewhere.
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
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
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { spawn as ptySpawn } from 'tauri-pty'
import '@xterm/xterm/css/xterm.css'

// Right-side session-history sidebar. Lives in its own file because
// App.tsx is already ~13k lines and the right sidebar's render tree
// (search box, time groups, pinned section, source-tier sections in
// later milestones) will keep growing through M2-M4. M1 ships an empty
// rail to prove the lockstep animation works on the right edge.
import { RightSidebar } from './RightSidebar'

// Glyph Settings (PR-1 spine - see _plans/2026-05-16-glyph-settings.md).
// Self-contained module so the comprehensive customization layer doesn't
// pile into App.tsx's already-large surface. PR-2 and PR-3 extend the
// sections inside this file without touching App.tsx beyond prop wiring.
import { SettingsView } from './SettingsView'

// Theme catalog (PR1a of _plans/2026-05-19-custom-themes.md). Imports the
// locked slot set, the bundled palettes, and the default theme pair that
// settings migration falls back on. Loaders + the applyTheme pipeline
// below treat this module as the source of truth.
import {
  BUNDLED_THEMES,
  DEFAULT_THEME_AUTO_PAIR,
  FALLBACK_THEME_ID,
  SLOT_KEYS,
  findBundledTheme,
  findThemeInCatalog,
  parseUserTheme,
  resolveThemeLabel,
  serializeUserTheme,
  type SlotKey,
  type ThemeMeta,
} from './themes/registry'

// PR2: in-app theme editor (modal lives in its own file to keep
// SettingsView lean - it's already over 3500 lines).
import { ThemeEditor } from './ThemeEditor'
// PR-polish: confirmation modal for glyph:// deep-link installs.
// Sits between the OS-routed URL and the fetch so a drive-by click
// gets a Glyph-styled prompt with the origin domain highlighted
// rather than a native window.confirm() that breaks the visual
// surface and gives less context.
import { ThemeInstallConfirm } from './ThemeInstallConfirm'

// PR1a polish: theme labels live in src/i18n/locales/{en,he}.ts under
// settings.themeCatalog.<id>.label and are resolved at render time via
// resolveThemeLabel(theme, t). The hardcoded English table that lived
// here before is gone - SettingsView and the /theme QuickPicker both
// use the helper now.

// In-session find (Ctrl+F). Lives in its own files so the engine stays
// trivially testable and the bar's render tree doesn't bloat App.tsx
// further. See _plans/2026-05-16-in-session-search.md.
import { FindBar } from './FindBar'
import {
  compilePattern,
  findMatchesInSession,
  groupMatchesByMessage,
  matchesForField,
  DEFAULT_OPTS as DEFAULT_FIND_OPTS,
  type Match as FindMatch,
  type SearchOpts as FindOpts,
  type ScanStatus as FindStatus,
  type SearchField as FindField,
} from './searchEngine'
// Step 3b: nested resizable panels for the in-tab layout tree. v4 API
// is Group/Panel/Separator (not the older PanelGroup/PanelResizeHandle).
// Group orientation is 'horizontal' (= dir 'row') or 'vertical' (= dir 'col').
import {
  Group as RrpGroup,
  Panel as RrpPanel,
  Separator as RrpSeparator,
} from 'react-resizable-panels'
import { rehypeHighlightMatches } from './highlightRehype'

// Cross-window drag-out detection. WebView2 stopped firing document-
// level `dragleave` at the window boundary, so tab tear-off (and the
// matching session-row tear-off in RightSidebar) drives the trigger
// from a cursor-position poll started in dragstart. Mid-drag spawn
// gives the smooth Chrome-style tear-off (new window appears under
// cursor, follow-loop on the Rust side tracks it until release).
// `cursorOutsideViewport` is the synchronous backstop for dragend if
// the poll missed the boundary crossing. See src/dragOutDetect.ts.
import { cursorOutsideViewport, startDragOutPoll } from './dragOutDetect'

// i18n. The init in src/i18n/index.ts runs at module evaluation time
// (imported from main.tsx); we re-import here for the hooks/helpers.
// See _plans/2026-05-17-i18n-english-rtl-preserved.md.
import i18n, {
  resolveActiveLanguage,
  directionFor,
  type LanguageChoice,
  type ActiveLanguage,
} from './i18n'
import { useTranslation } from 'react-i18next'

// Map file extension → CodeMirror language extension. Returns null when we don't
// have a parser for the language; CodeMirror still renders the file, just
// without syntax highlighting.
function getLanguageExtension(filename: string) {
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

type Role = 'user' | 'assistant' | 'thinking' | 'tool' | 'notice' | 'diff' | 'shell'
type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

interface Attachment {
  uid: string
  path: string        // absolute path on disk; what we pass to claude as @path
  name: string        // display name (filename)
  kind: 'image' | 'video' | 'file'
  previewUrl?: string // blob URL or asset:// URL for image/video thumbnails
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i
const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v|ogv)$/i

// CSS-pixel width of the file-tree sidebar (mirrors Tailwind `w-64` on the
// Sidebar <aside>). When the sidebar opens we grow the OS window leftward by
// this much so the main chat keeps its exact width - the sidebar slides in
// from "outside" the original window rather than stealing pixels from the
// content. See toggleSidebar in App() for the resize logic.
const SIDEBAR_CSS_WIDTH = 256

// Default and bounds for the right-side session-history sidebar width.
// INITIAL is the "fresh install" value and the target for double-click
// reset. Slightly wider than the file tree (256) so longer Hebrew titles
// in the history list don't truncate aggressively at default. MIN/MAX
// bound the drag-resize: 200 still fits short session titles legibly,
// 600 doesn't take half a typical 1920-wide monitor. Outside [MIN, MAX]
// the drag handle clamps and the pointer keeps moving without the width
// following - typical resize-rail behavior.
const RIGHT_SIDEBAR_INITIAL_WIDTH = 288
const RIGHT_SIDEBAR_MIN_WIDTH = 200
const RIGHT_SIDEBAR_MAX_WIDTH = 600

// Duration of the sidebar slide-in / slide-out animation. The CSS transition
// on the sidebar wrapper and the Rust window-resize animation BOTH use this
// value so they finish at the same frame. Adjust both - and the easing in
// `ease_out_cubic` (Rust) + `cubic-bezier(0.33, 1, 0.68, 1)` (CSS) - together,
// or the chat will drift mid-animation. Shared between left and right
// sidebars so they animate at identical pace when both are toggled.
const SIDEBAR_ANIM_MS = 200

function detectFileKind(name: string): Attachment['kind'] {
  if (IMAGE_EXT_RE.test(name)) return 'image'
  if (VIDEO_EXT_RE.test(name)) return 'video'
  return 'file'
}

interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheCreation: number
}

export interface ChatMessage {
  id: string
  role: Role
  text: string
  cost?: number
  tokens?: TokenUsage
  durationMs?: number
  attachments?: Attachment[]
  // True when this is a user message queued behind a still-streaming turn.
  // The bubble is rendered faded with a "ממתין בתור" indicator until the queue
  // drain effect actually fires it (at which point a fresh non-pending bubble
  // takes its place).
  pending?: boolean
  tool?: {
    name: string
    input: Record<string, unknown>
    status: 'running' | 'done' | 'error'
    // Phase 1 (harness coverage v0.1): tool_use_id is required so the UI can
    // post back a tool_result via send_tool_result. Empty string for legacy
    // tool bubbles created before stdin was bidirectional — we just won't be
    // able to respond to those.
    tool_use_id?: string
    // AskUserQuestion + future host-rendered harness tools store the user's
    // chosen answers here once submitted. Keyed by the question text so the
    // natural-language summary string can be reconstructed in canonical order.
    askAnswers?: Record<string, string>
    askSubmitted?: boolean
    permission_request_id?: string
    // v0.2 #5 (2026-05-21): set when this tool_use was emitted by a
    // subagent (Task/Agent). Carries the parent agent's tool_use_id so
    // the renderer can show a "via subagent" badge instead of having
    // subagent calls interleave with the main flow as peers.
    parent_tool_use_id?: string
  }
  // Pattern B result card payload. Populated when `role === 'diff'` so the
  // DiffBubble can render the raw git output with line-level highlighting
  // without having to re-parse it from `text`.
  diff?: {
    command: string
    output: string
    exitCode: number
  }
  // `!`-prefix shell execution result. Populated when `role === 'shell'` so
  // ShellBubble can render stdout / stderr / exit code without re-parsing
  // them out of `text`. `includeInPrompt` is user-controlled (default true):
  // a checkbox in the bubble lets the user opt this output OUT of the next
  // claude prompt, e.g. when they `!cat .env` and regret it. The output
  // bubble stays visible in the chat either way. `consumedAt` is the epoch
  // ms at which fireSend last prepended this entry onto an outgoing prompt;
  // once set, the entry is "spent" and won't be sent again on subsequent
  // turns (otherwise every claude turn would re-include every prior shell
  // output, blowing context).
  shell?: {
    command: string
    stdout: string
    stderr: string
    exitCode: number
    durationMs: number
    timedOut: boolean
    truncatedStdout: boolean
    truncatedStderr: boolean
    includeInPrompt: boolean
    consumedAt?: number
  }
}

export interface Session {
  uid: string
  // Step 3b of _plans/2026-05-18-split-panes-per-tab.md. When set, this
  // session is a *secondary pane* attached to the tab whose id matches
  // `parentTabId`; it doesn't appear in the tab strip. Undefined / missing
  // means the session IS the tab's primary (creates a tab in the strip).
  // Backwards compatible because every pre-step-3b session lacks the
  // field — they all become primaries on load.
  parentTabId?: string
  // Phase 0.5 PR4: which Glyph account "owns" this session. Drives the
  // CLAUDE_CONFIG_DIR the backend uses when spawning `claude`, so all
  // assistant traffic for this tab is billed to the right account.
  // Optional in the shape because (a) pre-PR4 sessions on disk don't
  // carry it, and (b) the backend's save_sessions backstop stamps it
  // with the current default whenever a session is saved without one.
  // Net effect: a missing accountId is automatically adopted by the
  // default account on next save; no migration needed.
  accountId?: string
  // Per-session workspace (cwd). When set, this session opens with
  // THIS directory regardless of what other tabs are pointed at — each
  // tab can be on a different project. When undefined, falls back to
  // the app-level globalDefaultWorkspace (last picked workspace —
  // legacy single-workspace behavior). New tabs created after the user
  // picks a workspace inherit it via the module slot below.
  workspaceCwd?: string | null
  claudeSessionId: string | null
  title: string
  messages: ChatMessage[]
  totalCost: number
  totalTokens: TokenUsage
  model: string
  selectedModel: string | null
  permissionMode: PermissionMode
  effort: Effort | null
  // Subagent that should drive the next turn (`--agent <name>` flag on the
  // claude spawn). Default lifetime is per-turn: cleared on the `sdk:result`
  // event after that turn completes, so picking 'Explore' for a one-off
  // exploration doesn't silently leak into every subsequent message. Pin via
  // `agentPinned` to keep it across turns.
  selectedAgent: string | null
  agentPinned: boolean
  isStreaming: boolean
  error: string | null
  // FIFO queue: messages submitted while a previous response was still streaming.
  // Each entry carries the same `id` as its corresponding "pending" user bubble
  // in `messages`, so the UI can jump-to-front or cancel a specific queued
  // entry by ID rather than relying on text-match heuristics.
  queue: Array<{ id: string; text: string; attachments: Attachment[] }>
  // Inventory advertised by `claude` in the `system init` message. Used by the
  // streaming-tip rotator and the slash-command palette. Re-derived on every
  // session init; not persisted across app restarts.
  slashCommands: string[]
  skills: string[]
  agents: string[]
  plugins: string[]
  mcpServers: string[]
  streamStartedAt: number | null
  // Live token counts for the current in-flight turn. Updated as assistant
  // messages arrive; cleared on result/cancel.
  liveTokens: TokenUsage | null
  // Per-session "objective" string set via /goal. Glyph prepends it to every
  // outgoing prompt so the model is reminded of the long-running goal even
  // when the immediate user message is terse. Stays null when not set -
  // null vs "" matters here so we don't prepend an empty `Goal:` line.
  goal: string | null
  // Per-session list of extra directories the user granted claude read
  // access to via /add-dir. Each entry is passed as a separate `--add-dir`
  // flag in start_session. Optional in the type because saved files from
  // older Glyph versions don't carry this field.
  addedDirs?: string[]
  // True once the user has explicitly named this session (e.g. via /rename
  // or right-click → rename). Suppresses the AI-generated title auto-fill
  // so we don't override an intentional choice. The first-message preview
  // auto-rename does NOT flip this - that one is a placeholder that the
  // AI summary is meant to improve on.
  manuallyRenamed?: boolean
  // Per-tab accent color, picked via right-click → color. Stored as a CSS
  // colour string (hex, rgb()) so a future iteration can use anything from
  // a 4-bit named palette to a full RGB picker without schema changes.
  // null/undefined = no accent.
  color?: string | null
  // Marker for "this session has finished a turn but the user hasn't
  // seen it yet" - set on streaming-done when Glyph isn't focused or
  // the tab isn't active, cleared when the user activates the tab. The
  // TabStrip renders a small dot for these so you can tell at a glance
  // which background tabs have new content.
  hasUnread?: boolean
  // Per-session mute. When true: no chime, no desktop notification, no
  // unread badge on streaming-done. Lets the user silence one tab
  // (e.g. a long background research turn) without disabling the
  // global cue for every other session. Toggled via right-click menu.
  muted?: boolean
  // Per-session pin. Currently meaningful only for entries in
  // archivedSessions - the right sidebar's "מוצמדות" section surfaces
  // pinned archive entries at the top, and they're immune from the
  // 100-cap eviction policy (see capArchive). Open tabs don't display
  // a pin affordance because the tab strip already keeps them visible.
  pinned?: boolean
  // Composer draft autosaved per session. Persisted with the rest of
  // the session blob so an accidental tab close / app crash / window
  // pop-out doesn't lose a long prompt the user was composing. Cleared
  // when the user submits (or via /clear). Optional in the type so
  // older state files load without migration.
  composerDraft?: string
  // Epoch ms timestamp set when the session is archived via handleCloseSession.
  // Present only on entries in the `archivedSessions` array - open sessions
  // never have it. Used by ResumePickerModal to sort the archive by recency.
  archivedAt?: number
  // Total context window size in tokens for the active model. Populated
  // from the `system init` payload when available; otherwise resolved from
  // MODEL_CONTEXT_WINDOW lookup at render time. Drives the statusline's
  // context-usage progress bar (used % = sum(totalTokens) / contextWindowSize).
  contextWindowSize?: number | null
  // Pro/Max rate-limit windows reported in the `result` message. Both
  // sub-objects can be undefined when the user is on API-key billing -
  // the statusline hides the segment in that case. `usedPercentage` is a
  // 0..100 float within the named rolling window; `resetsAt` is Unix
  // epoch seconds at which the window rolls over.
  rateLimits?: {
    fiveHour?: { usedPercentage: number; resetsAt: number | null }
    sevenDay?: { usedPercentage: number; resetsAt: number | null }
  }
  // Phase 6a (2026-05-21): in-progress assistant text accumulated from
  // sdk:assistant_delta events when --include-partial-messages is on.
  // Rendered as a ghost bubble at the bottom of the chat while claude
  // streams. Cleared on sdk:assistant (full message arrived) or
  // sdk:assistant_stream_done (turn ended). Empty/undefined when
  // partials are off — the existing sdk:assistant path runs unchanged.
  streamingAssistantText?: string
  // AskUserQuestion correction watchdog (added 2026-05-20).
  // Why: when claude routes AskUserQuestion through the MCP permission
  // bridge, the bridge replies with `behavior:"deny" + message:"User has
  // answered..."`. Claude's CLI then forwards that to the model as a
  // tool_result with `is_error=true`, even though the answer is right
  // there in the content. The model probabilistically reads the flag
  // and narrates "the tool errored out / timed out," then falls back to
  // inline questions or guessed defaults. The system-prompt nudge bans
  // the wording, but is not 100% reliable. The watchdog catches the
  // banned wording post-turn and auto-injects a corrective follow-up
  // turn so the model re-reads the tool_result and continues normally.
  //
  // Fields:
  //   askUserSubmittedAt    - ms epoch of the most recent successful
  //                           AskUserQuestion submit. Set by the card,
  //                           consumed by the sdk:result handler.
  //   askUserWatchdogFiredAt - ms epoch of the watchdog's last firing.
  //                            Used to enforce a single correction per
  //                            arming (no infinite loops).
  askUserSubmittedAt?: number
  askUserWatchdogFiredAt?: number
}

// Step 2 of _plans/2026-05-18-split-panes-per-tab.md. Runtime contract for
// the tab-as-layout-container model. v1 (this commit): single-leaf layouts
// only, derived from sessions[] — the on-disk shape is unchanged. Step 3
// introduces actual splits + reads `kind: 'container'`; persistence
// migration to v2 lands with step 3 when there's pane-tree data worth
// versioning.
type PaneId = string
type TabId = string
type ContainerId = string

type LayoutNode =
  | { kind: 'leaf'; paneId: PaneId }
  | {
      kind: 'container'
      id: ContainerId
      dir: 'row' | 'col'
      // Invariant: children.length === ratios.length; ratios sum to 1;
      // every ratio is in (0, 1). N-ary on purpose — three panes in a row
      // is one Container, not nested same-direction splits.
      children: LayoutNode[]
      ratios: number[]
    }

interface Tab {
  id: TabId
  name: string
  color?: string
  pinned?: boolean
  muted?: boolean
  archivedAt?: number
  // Always exactly one root node. In step 2 always `{ kind: 'leaf' }`
  // because no UI can split yet.
  layout: LayoutNode
  // The pane inside this tab that owns keyboard focus, voice dispatch,
  // and stream-event render target. In step 2 == layout.paneId since
  // there's only one pane per tab.
  activePaneId: PaneId
  // When set, the layout tree is hidden and only this pane renders
  // fullscreen. Step 2 keeps it null; step 4 wires the Alt+Z chord.
  zoomedPaneId: PaneId | null
}

// Step 3a: per-tab override that customizes the layout away from the
// single-leaf default. Empty `tabLayouts` map means every tab inherits
// the leaf-of-its-session layout the derivation produces. step 3b's
// splitPane writes an override; step 3c persists this slot.
interface TabLayoutOverride {
  layout: LayoutNode
  activePaneId: PaneId
  zoomedPaneId: PaneId | null
}

// Walk a LayoutNode tree and check whether any leaf references the given
// pane id. Used by the orphan-promote effect to decide if a Session with
// parentTabId still belongs in its claimed tab's layout.
function layoutReferencesPane(node: LayoutNode, paneId: PaneId): boolean {
  if (node.kind === 'leaf') return node.paneId === paneId
  return node.children.some((c) => layoutReferencesPane(c, paneId))
}

// Pure layout mutators used by splitActivePane / closeActivePane / drag-
// resize capture in step 4. All return a new tree (immutable) so React
// can diff the override map cleanly; original input is never mutated.

// Replace the leaf with `targetPaneId` by a 2-child container of (target,
// newLeaf) in the given direction. `position` controls where newLeaf
// goes relative to the target: 'after' (default, Split right/down) puts
// the new pane to the right or below; 'before' (Split left/up) puts it
// to the left or above. Returns the unchanged tree if the target
// wasn't found.
function splitLeafInLayout(
  node: LayoutNode,
  targetPaneId: PaneId,
  newLeaf: LayoutNode,
  dir: 'row' | 'col',
  containerId: ContainerId,
  position: 'before' | 'after' = 'after',
): LayoutNode {
  if (node.kind === 'leaf') {
    if (node.paneId !== targetPaneId) return node
    return {
      kind: 'container',
      id: containerId,
      dir,
      children: position === 'before' ? [newLeaf, node] : [node, newLeaf],
      ratios: [0.5, 0.5],
    }
  }
  return {
    ...node,
    children: node.children.map((c) =>
      splitLeafInLayout(c, targetPaneId, newLeaf, dir, containerId, position),
    ),
  }
}

// Remove the leaf with `targetPaneId`. Returns the new tree, or null if
// the tree is now empty (the closed leaf was the only one). Same-id
// containers with one surviving child collapse to that child, and the
// remaining sibling ratios are renormalized to sum to 1.
function removeLeafFromLayout(
  node: LayoutNode,
  targetPaneId: PaneId,
): LayoutNode | null {
  if (node.kind === 'leaf') {
    return node.paneId === targetPaneId ? null : node
  }
  const newChildren: LayoutNode[] = []
  const newRatios: number[] = []
  let touched = false
  node.children.forEach((c, i) => {
    const next = removeLeafFromLayout(c, targetPaneId)
    if (next === null) {
      touched = true
    } else {
      if (next !== c) touched = true
      newChildren.push(next)
      newRatios.push(node.ratios[i] ?? 1 / node.children.length)
    }
  })
  if (!touched) return node
  if (newChildren.length === 0) return null
  if (newChildren.length === 1) return newChildren[0]
  const sum = newRatios.reduce((a, b) => a + b, 0)
  const normalized =
    sum > 0
      ? newRatios.map((r) => r / sum)
      : newRatios.map(() => 1 / newRatios.length)
  return { ...node, children: newChildren, ratios: normalized }
}

// First (left/top-most) leaf in the tree. Used to pick a survivor on
// close: when the closing pane was the tab's primary, the survivor is
// promoted to primary and the tab is re-keyed under its uid.
function firstLeafInLayout(node: LayoutNode): PaneId | null {
  if (node.kind === 'leaf') return node.paneId
  for (const c of node.children) {
    const r = firstLeafInLayout(c)
    if (r) return r
  }
  return null
}

// Tree depth: 0 for a leaf, 1 + max(child depths) for a container. Used
// to enforce the step-4 cap of 3 (a layout with 3 levels of containers,
// e.g. container(container(container(leaf, leaf), leaf), leaf)).
function layoutDepth(node: LayoutNode): number {
  if (node.kind === 'leaf') return 0
  return 1 + Math.max(0, ...node.children.map(layoutDepth))
}

// Set the ratios of the container with `containerId` to the given array.
// Caller is responsible for ensuring length matches the container's
// children count and the values sum to 1 (or close — react-resizable-
// panels normalizes internally for its own use, so we mirror the same).
function setContainerRatios(
  node: LayoutNode,
  containerId: ContainerId,
  ratios: number[],
): LayoutNode {
  if (node.kind === 'leaf') return node
  if (node.id === containerId && node.children.length === ratios.length) {
    return { ...node, ratios }
  }
  return {
    ...node,
    children: node.children.map((c) =>
      setContainerRatios(c, containerId, ratios),
    ),
  }
}

// Step 4 depth cap (matches the plan). Splitting is allowed when the
// resulting tree has depth <= MAX_LAYOUT_DEPTH.
const MAX_LAYOUT_DEPTH = 3

// Symmetric counterpart to firstLeafInLayout — used when navigating
// leftward/upward so the focused pane lands on the rightmost/bottommost
// leaf of the destination subtree (mirrors how Warp / iTerm2 do it).
function lastLeafInLayout(node: LayoutNode): PaneId | null {
  if (node.kind === 'leaf') return node.paneId
  for (let i = node.children.length - 1; i >= 0; i--) {
    const r = lastLeafInLayout(node.children[i])
    if (r) return r
  }
  return null
}

// Find the path (sequence of child indices) from root to the leaf with
// `paneId`. Returns null when the leaf isn't in the tree. The path is
// the address used by findPaneInDirection to walk back up to a
// directionally-matching ancestor.
function findPathToLeaf(
  node: LayoutNode,
  paneId: PaneId,
  path: number[] = [],
): number[] | null {
  if (node.kind === 'leaf') {
    return node.paneId === paneId ? path : null
  }
  for (let i = 0; i < node.children.length; i++) {
    const found = findPathToLeaf(node.children[i], paneId, [...path, i])
    if (found) return found
  }
  return null
}

// Directional pane focus: given the layout tree, the currently-focused
// pane, and a direction, return the pane id of the "next pane in that
// direction" or null if there isn't one. Walks up the path from the
// focused leaf looking for an ancestor whose `dir` matches the requested
// axis ('row' for left/right, 'col' for up/down) AND has a sibling
// of the path-child in the requested step direction.
function findPaneInDirection(
  layout: LayoutNode,
  currentPaneId: PaneId,
  dir: 'left' | 'right' | 'up' | 'down',
): PaneId | null {
  const path = findPathToLeaf(layout, currentPaneId)
  if (!path) return null
  const wantedAxis: 'row' | 'col' =
    dir === 'left' || dir === 'right' ? 'row' : 'col'
  const step = dir === 'right' || dir === 'down' ? +1 : -1

  for (let depth = path.length - 1; depth >= 0; depth--) {
    let ancestor: LayoutNode = layout
    for (let i = 0; i < depth; i++) {
      if (ancestor.kind !== 'container') return null
      ancestor = ancestor.children[path[i]]
    }
    if (ancestor.kind !== 'container') continue
    if (ancestor.dir !== wantedAxis) continue
    const childIdx = path[depth]
    const siblingIdx = childIdx + step
    if (siblingIdx < 0 || siblingIdx >= ancestor.children.length) continue
    const sibling = ancestor.children[siblingIdx]
    // Descend into the sibling: stepping forward picks the leftmost
    // leaf, stepping backward picks the rightmost. Mirrors what a
    // sighted user expects when moving the cursor across a 2-D grid.
    return step > 0 ? firstLeafInLayout(sibling) : lastLeafInLayout(sibling)
  }
  return null
}

// Composer history entry. One per submitted prompt or `!`-shell command,
// stored exactly as the user typed it (so `!ls -la` survives recall as `!ls
// -la`, not as the stripped `ls -la`). Persisted per-workspace in
// `app_local_data_dir/history.json` keyed by absolute workspace path.
//
// Consecutive duplicates collapse on append (the most recent occurrence
// updates its timestamp). Capped at 1000 entries per workspace (bash
// HISTSIZE default), oldest rolls off.
interface HistoryEntry {
  text: string
  at: number
}
const HISTORY_MAX_PER_WORKSPACE = 1000

// Categorised entry in the `/` typeahead palette. Built from the session's
// init inventory and grouped by `kind` in the UI so users can tell at a glance
// whether they're picking a built-in command, a skill, an agent, a plugin, or
// an MCP-provided action.
type PaletteKind = 'command' | 'skill' | 'agent' | 'plugin' | 'mcp'
export interface PaletteItem {
  // The string actually inserted into the input on selection (typically the
  // command name including any namespace prefix). Comparison is case-sensitive
  // because Claude's slash command identifiers are case-sensitive.
  value: string
  // Human-friendly display string. For non-namespaced commands this is the
  // same as `value`; for namespaced ones we strip the namespace so the visible
  // text is the bare command name.
  label: string
  kind: PaletteKind
  // One-line description sourced from the official command reference for
  // built-in commands. Empty for user-installed skills / plugins / MCP entries
  // because their definitions don't ship a description over the init payload.
  description?: string
}

// Metadata for the well-known built-in subagents that ship with Claude Code,
// surfaced in the agent pill tooltip and (when known) inline with the agent
// name. The `model` field is verified empirically - running `claude --print
// --agent Explore` switches the session model to claude-haiku-4-5, so the
// pill shows "agent: Explore · Haiku". User-installed agents (anything not in
// this map - vercel:*, custom .claude/agents entries, etc.) render as just
// "agent: <name>" with no extra annotation.
//
// `caveat` flags subagents that Anthropic designed for delegation by the main
// session (via the Task tool) rather than direct conversation. Picking them
// in the palette technically works - `--agent Explore` does run - but the
// agent's system prompt may not produce useful output for general prompts.
// We surface the caveat in the palette description (with a ⚠) and in the
// pill tooltip so the user knows what they're picking.
const AGENT_INFO: Record<
  string,
  { model?: string; description: string; caveat?: string }
> = {
  Explore: {
    model: 'Haiku',
    description: 'Read-only codebase exploration. Optimised for fast search and reading.',
    caveat:
      'Designed to be delegated to by the main claude session. Direct conversation often produces limited or empty output.',
  },
  Plan: {
    description: 'Planning subagent - drafts a plan before any code changes.',
    caveat:
      'Designed for delegation. Best invoked indirectly by the main session, not as a standalone agent.',
  },
  'general-purpose': {
    description: 'General-purpose subagent with full tool access. Closest to a stock claude session - works for arbitrary prompts.',
  },
  claude: {
    description: 'The main Claude session (default). Selecting this is equivalent to clearing the agent.',
  },
  'claude-code-guide': {
    description: 'Built-in guide for Claude Code questions (features, hooks, MCP, slash commands, SDK usage).',
  },
  'statusline-setup': {
    description: 'Helper subagent for configuring Claude Code\'s status line.',
    caveat: 'Specialized for status-line config. Not a general-purpose agent.',
  },
}

// One-line summaries for every official built-in command, extracted from
// https://code.claude.com/docs/en/commands. Surfaced in the palette so users
// don't have to memorise what each command does. Aliases share the canonical
// command's description (e.g. /cost, /stats → /usage).
const COMMAND_DESCRIPTIONS: Record<string, string> = {
  'add-dir': 'Add a working directory for file access',
  agents: 'Manage subagent configurations',
  'agents-editor': 'Open the Glyph editor for ~/.claude/agents/',
  'autofix-pr': 'Watch the current branch\'s PR and push fixes when CI fails',
  background: 'Detach the session to run as a background agent',
  batch: 'Orchestrate large-scale changes in parallel worktrees',
  branch: 'Branch the current conversation at this point',
  btw: 'Ask a quick side question without adding to the conversation',
  chrome: 'Configure the Claude in Chrome integration',
  'claude-api': 'Load Claude API reference for tool use, streaming, etc.',
  clear: 'Start a new conversation with empty context',
  color: 'Set the prompt bar color for this session',
  compact: 'Free up context by summarizing the conversation so far',
  config: 'Open the Settings interface',
  context: 'Visualize current context window usage as a grid',
  copy: 'Copy the last assistant response to clipboard',
  cost: 'Show session cost (alias for /usage)',
  debug: 'Enable debug logging and troubleshoot issues',
  desktop: 'Continue this session in the Claude Code Desktop app',
  diff: 'Open interactive diff viewer for uncommitted changes',
  doctor: 'Diagnose and verify your Claude Code installation',
  effort: 'Set the model effort level (low / medium / high / xhigh / max)',
  exit: 'Exit the CLI',
  export: 'Export the conversation as plain text',
  'extra-usage': 'Configure extra usage to keep working when rate-limited',
  fast: 'Toggle fast mode on or off',
  feedback: 'Submit feedback or bug report to Anthropic',
  'fewer-permission-prompts': 'Add a tool allowlist to reduce permission prompts',
  focus: 'Toggle a minimal focus view',
  goal: 'Set a goal Claude works toward across turns',
  heapdump: 'Write a JS heap snapshot for diagnosing memory usage',
  help: 'Show help and available commands',
  hooks: 'View hook configurations for tool events',
  ide: 'Manage IDE integrations',
  init: 'Initialize the project with a CLAUDE.md guide',
  insights: 'Generate a report analyzing your sessions',
  'install-github-app': 'Set up the Claude GitHub Actions app for a repo',
  'install-slack-app': 'Install the Claude Slack app',
  keybindings: 'Open or create the keybindings config',
  login: 'Sign in to your Anthropic account',
  logout: 'Sign out (affects ALL Claude Code clients on this machine)',
  loop: 'Run a prompt repeatedly while the session stays open',
  mcp: 'Manage MCP server connections and OAuth',
  memory: 'Edit CLAUDE.md memory files (global / project / auto)',
  mobile: 'Show QR to download the Claude mobile app',
  model: 'Select or change the AI model',
  passes: 'Share a free week of Claude Code with friends',
  permissions: 'Manage allow / ask / deny rules for tools',
  plan: 'Enter plan mode from the prompt',
  plugin: 'Manage Claude Code plugins',
  powerup: 'Discover features through quick interactive lessons',
  'privacy-settings': 'View and update privacy settings (Pro/Max only)',
  radio: 'Open Claude FM lo-fi radio in your browser',
  recap: 'Generate a one-line summary of the current session',
  'release-notes': 'View the changelog in an interactive picker',
  'reload-plugins': 'Reload all active plugins without restarting',
  'remote-control': 'Make this session available for remote control',
  'remote-env': 'Configure the default remote environment',
  rename: 'Rename the current session',
  resume: 'Resume a conversation by ID or name',
  review: 'Review a pull request locally',
  rewind: 'Rewind the conversation and/or code to a checkpoint',
  sandbox: 'Toggle sandbox mode',
  schedule: 'Create or manage scheduled routines',
  'scroll-speed': 'Adjust mouse-wheel scroll speed',
  'security-review': 'Analyze pending changes for security vulnerabilities',
  'setup-bedrock': 'Configure Amazon Bedrock authentication',
  'setup-vertex': 'Configure Google Vertex AI authentication',
  simplify: 'Review recently changed files for quality / efficiency fixes',
  skills: 'List and manage available skills',
  'skills-editor': 'Open the Glyph editor for ~/.claude/skills/',
  stats: 'Show session stats (alias for /usage)',
  status: 'Open the Settings Status tab',
  statusline: 'Configure the status line',
  stickers: 'Order Claude Code stickers',
  stop: 'Stop the current background session',
  tasks: 'List and manage background tasks',
  'team-onboarding': 'Generate a team onboarding guide from your usage',
  teleport: 'Pull a Claude Code web session into this terminal',
  'terminal-setup': 'Configure terminal keybindings for shortcuts',
  theme: 'Change the color theme',
  tui: 'Set the terminal UI renderer (default / fullscreen)',
  ultraplan: 'Draft a plan in an ultraplan cloud session',
  ultrareview: 'Run a deep, multi-agent cloud code review',
  upgrade: 'Open the upgrade page to switch plan tier',
  usage: 'Show session cost, plan usage limits, and activity stats',
  voice: 'Toggle voice dictation',
  'web-setup': 'Connect GitHub for Claude Code on the web',
}

// Commands Glyph implements itself instead of forwarding to claude. Excluded
// from the deferred-commands set below so the dispatcher's switch catches
// them first.
const NATIVELY_HANDLED_COMMANDS = new Set([
  'clear',
  'new',
  'reset',
  'usage',
  'cost',
  'stats',
  'help',
  'exit',
  'quit',
  'copy',
  'agents',
  'skills',
  'memory',
  'model',
  'effort',
  'permissions',
  'allowed-tools',
  'init',
  // CLI-settings that map to Glyph-native equivalents (Phase 2.5 / option B).
  // Each one configures Glyph's own UI rather than the CLI's terminal renderer.
  'focus',
  'fullscreen',
  'tui',
  'theme',
  'keybindings',
  'statusline',
  'diff',
  'rename',
  'context',
  'goal',
  'recap',
  'insights',
  'review',
  'security-review',
  'compact',
  'branch',
  'resume',
  'export',
  'add-dir',
  'config',
  'skills-editor',
  'plugin',
  'mcp',
  'agents-editor',
  'hooks',
  'login',
  'rewind',
  // External-shortcut commands: each dispatches to glyph_open_url against a
  // URL pulled from EXTERNAL_SHORTCUTS. Commands whose canonical URL we
  // can't verify (rule 1) are still listed here so the palette pick is
  // intercepted; the dispatcher pushes a "not linked yet" notice instead
  // of fabricating a URL.
  'upgrade',
  'privacy-settings',
  'desktop',
  'mobile',
  'chrome',
  'radio',
  'stickers',
  'passes',
])

// Bundled skills (per the official docs they're tagged **[Skill]**). Skills
// run fine via `--print` because the CLI preprocesses them before sending to
// the API, so they should NOT be deferred - they fall through to the regular
// send path the same way user-installed skills do.
const BUNDLED_SKILLS = new Set([
  'batch',
  'claude-api',
  'debug',
  'fewer-permission-prompts',
  'loop',
  'schedule',
  'simplify',
])

// Built-in commands that genuinely require interactive REPL behaviour and
// would otherwise produce claude's "isn't available in this environment"
// reply. The dispatcher catches these and renders a Glyph notice instead.
// Computed from COMMAND_DESCRIPTIONS so adding a new entry to the doc map
// auto-defers it (safe default - explicit native handler can opt back out).
const DEFERRED_INTERACTIVE_COMMANDS = new Set(
  Object.keys(COMMAND_DESCRIPTIONS).filter(
    (cmd) => !NATIVELY_HANDLED_COMMANDS.has(cmd) && !BUNDLED_SKILLS.has(cmd)
  )
)

// Canonical list of Claude Code built-in commands and bundled skills, sourced
// from https://code.claude.com/docs/en/commands. The `system init` message's
// `slash_commands` field is genuinely incomplete - it surfaces user-installed
// skills and a handful of CLI built-ins, but omits most of the command set
// (e.g. /btw, /help, /agents, /mcp, /plugin, /diff, /copy, /rewind, /teleport).
// We therefore MERGE this baseline with the live inventory rather than picking
// one or the other.
//
// Trade-off: this list is hand-maintained against the docs and goes stale when
// Anthropic ships new commands. Periodically refresh from the docs URL above.
// Aliases are NOT included as separate entries (they're noted in the docs but
// would clutter the palette); the canonical names cover the discovery use case.
// Versioned removals (e.g. /pr-comments removed 2.1.91, /vim removed 2.1.92)
// are excluded.
const BASELINE_SLASH_COMMANDS = [
  'add-dir',
  'agents',
  'agents-editor',
  'autofix-pr',
  'background',
  'batch',
  'branch',
  'btw',
  'chrome',
  'claude-api',
  'clear',
  'color',
  'compact',
  'config',
  'context',
  'copy',
  'cost',
  'debug',
  'desktop',
  'diff',
  'doctor',
  'effort',
  'exit',
  'export',
  'extra-usage',
  'fast',
  'feedback',
  'fewer-permission-prompts',
  'focus',
  'goal',
  'heapdump',
  'help',
  'hooks',
  'ide',
  'init',
  'insights',
  'install-github-app',
  'install-slack-app',
  'keybindings',
  'login',
  'logout',
  'loop',
  'mcp',
  'memory',
  'mobile',
  'model',
  'passes',
  'permissions',
  'plan',
  'plugin',
  'powerup',
  'privacy-settings',
  'radio',
  'recap',
  'release-notes',
  'reload-plugins',
  'remote-control',
  'remote-env',
  'rename',
  'resume',
  'review',
  'rewind',
  'sandbox',
  'schedule',
  'scroll-speed',
  'security-review',
  'setup-bedrock',
  'setup-vertex',
  'simplify',
  'skills',
  'skills-editor',
  'stats',
  'status',
  'statusline',
  'stickers',
  'stop',
  'tasks',
  'team-onboarding',
  'teleport',
  'terminal-setup',
  'theme',
  'tui',
  'ultraplan',
  'ultrareview',
  'upgrade',
  'usage',
  'voice',
  'web-setup',
]

// External-shortcut routing table. Each entry maps a CLI command name to
// the public URL Glyph should hand to glyph_open_url. `null` means "we know
// the CLI has this command but we couldn't verify a canonical URL without
// guessing" (CLAUDE.md rule 1: verify, don't hallucinate). For null entries
// the dispatcher pushes an honest notice telling the user the command is
// recognised but not yet linked; running `claude /<cmd>` in their terminal
// directly is the documented escape hatch until we fill in the URL.
//
// To fill in a `null`: verify the URL from Anthropic's docs or by observing
// what the CLI actually opens, then replace the null and remove this comment
// for that entry. Don't guess.
// labelKey is an i18n key inside chrome:externalShortcuts.*. Labels are
// resolved via i18n.t at usage time so a language switch reflows them
// without a rebuild.
const EXTERNAL_SHORTCUTS: Record<string, { url: string | null; labelKey: string }> = {
  upgrade: {
    url: 'https://claude.ai/upgrade',
    labelKey: 'chrome:externalShortcuts.upgrade',
  },
  'privacy-settings': {
    url: 'https://claude.ai/settings/privacy',
    labelKey: 'chrome:externalShortcuts.privacySettings',
  },
  desktop: {
    url: 'https://claude.com/download',
    labelKey: 'chrome:externalShortcuts.desktop',
  },
  mobile: {
    url: 'https://claude.com/download',
    labelKey: 'chrome:externalShortcuts.mobile',
  },
  chrome: { url: null, labelKey: 'chrome:externalShortcuts.chrome' },
  radio: { url: null, labelKey: 'chrome:externalShortcuts.radio' },
  stickers: { url: null, labelKey: 'chrome:externalShortcuts.stickers' },
  passes: { url: null, labelKey: 'chrome:externalShortcuts.passes' },
}

// Glyph-level user settings persisted to `app_local_data_dir/glyph-settings.json`
// via the load_glyph_settings / save_glyph_settings Rust commands. Keep the
// shape narrow and well-defaulted - every consumer should tolerate missing
// fields and write back the merged result.
//
// PR1a (custom themes - _plans/2026-05-19-custom-themes.md): the legacy
// `theme: 'light' | 'dark' | 'auto'` field is gone, replaced by themeId
// + optional themeAutoPair + themeLightnessOffset on GlyphSettings (see
// below). The settings-load migration reads `parsed.theme` via inline
// typed-access only - no top-level alias needed anymore.

// Play a brief two-note "done" chime via the Web Audio API. No asset
// bundled - synthesised in-process to keep the binary lean. Triggered
// when a session finishes streaming AND Glyph doesn't have focus,
// mirroring the notification logic so the cue doesn't fire while the
// user is actively watching the chat.
function playDoneChime() {
  try {
    type CtxCtor = typeof AudioContext
    interface WindowMaybePrefixedAudio extends Window {
      webkitAudioContext?: CtxCtor
    }
    const w = window as WindowMaybePrefixedAudio
    const Ctx: CtxCtor | undefined = window.AudioContext ?? w.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime
    const notes = [880, 1320] // A5, E6 - pleasant rising arpeggio
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      osc.connect(gain)
      gain.connect(ctx.destination)
      const t = now + i * 0.08
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(0.18, t + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18)
      osc.start(t)
      osc.stop(t + 0.2)
    })
    setTimeout(() => ctx.close().catch(() => {}), 600)
  } catch (e) {
     
    console.warn('[glyph sound] playDoneChime failed:', e)
  }
}

// Per-segment visibility for Glyph's status bar. Glyph-native equivalent of
// the CLI's /statusline - every consumer of GlyphSettings is partial-tolerant
// so new fields can be added without busting saved files from older builds.
interface StatusBarConfig {
  showModel: boolean
  showTokens: boolean
  showCost: boolean
  showState: boolean
  showContext: boolean
  showRateLimits: boolean
  showGitBranch: boolean
}
// PR-1 spine for the comprehensive Settings system (see
// _plans/2026-05-16-glyph-settings.md). PR-2 extends with typography,
// layout, composer + a code-bundled preset catalog.
interface AppearanceSettings {
  // CSS color string (hex). Validated on apply via CSS.supports('color', ...)
  // before any write to the DOM or to disk - a malicious or corrupt value
  // never reaches the renderer.
  accentColor: string
}

// PR-2: typography knobs. Font families are enum keys (not free strings)
// so we control which stacks ship with the binary - free text would let
// users specify a non-bundled font that falls back silently and feels
// broken. PR-3 may add a custom-family override.
type SansFontChoice = 'heebo' | 'system'
type MonoFontChoice = 'jetbrains-mono' | 'consolas-system'
interface TypographySettings {
  // Chat bubble body text size in CSS pixels. Clamped to [11, 22] on
  // apply - outside that range the layout breaks (tab strip overflow on
  // the high end, illegible on the low end).
  chatFontSize: number
  // Code-block font size. Lower than chat because monospace fonts run
  // visually heavier than proportional ones at the same pixel size.
  monoFontSize: number
  // Line-height multiplier. Hebrew reads better at 1.7+ (nikud breathing
  // room); Latin reads fine at 1.4-1.6. Clamped [1.2, 2.2].
  lineHeight: number
  // Sans + mono family choices. Both fall through to safe system
  // fallbacks so a missing Google-Fonts download doesn't break the UI.
  fontFamily: SansFontChoice
  monoFontFamily: MonoFontChoice
}

// PR-2: layout & density knobs. The enum keys map to curated CSS-pixel
// values resolved by applyLayout below - the UI picks from a small set
// of opinionated choices instead of a slider, per rule 10 (lazy user).
type DensityChoice = 'compact' | 'cozy' | 'comfortable'
interface LayoutSettings {
  // Vertical breathing room between chat messages. Maps to:
  //   compact     -> 4px gap
  //   cozy        -> 12px gap
  //   comfortable -> 20px gap
  density: DensityChoice
  // Composer textarea min-height in CSS pixels. Clamped to [36, 200].
  // Larger value = the chat box always shows N lines even when empty,
  // which some users prefer for drafting long prompts.
  composerMinHeight: number
}

// PR-2: composer behavior toggles. Wired into the existing Composer
// keydown handler via prop drilling - the handler stays the single
// source of truth for input behavior.
interface ComposerSettings {
  // true (default): Enter sends, Shift+Enter newline. Matches modern
  // chat tools (Slack, Claude.ai, ChatGPT). false: swap - Shift+Enter
  // sends, Enter newline. Matches older IM clients.
  submitOnEnter: boolean
  // Kept optional + unread for backward-compat with settings files
  // written by the brief "single-language voice with persistence"
  // polish iteration. The current voice implementation runs HE + EN
  // recognizers in parallel and dedupes — no per-user language pref
  // exists. Field stays so old settings files load without error.
  voiceLanguage?: 'he-IL' | 'en-US'
}

// PR-3: defaults applied to every freshly-opened session. Replaces the
// hard-coded values in newSession(). 'inherit' means "carry over the
// last value the user picked for an open tab" - falls back to the
// listed default if no previous tab exists yet.
//
// The model id is an opaque string: 'inherit' = Glyph-only sentinel
// (resolved at session-create time, see handleNewSession); '' = no
// override, claude picks its built-in default; any other value is
// passed to `claude --model <value>` - family alias ('opus', 'sonnet',
// 'haiku') or a pinned id from modelChoices().
type SessionModelChoice = string
type SessionEffortChoice = 'inherit' | 'none' | Effort
interface SessionDefaultsSettings {
  // Model new sessions open with. The string ID matches what `claude`
  // expects on `--model`; 'inherit' is Glyph-only and is resolved at
  // session-create time.
  model: SessionModelChoice
  // Permission mode for new sessions. Defaults to 'acceptEdits' to
  // match the historical behavior before this knob existed.
  permissionMode: PermissionMode
  // Reasoning effort. 'none' means don't pass --effort; 'inherit' means
  // copy from the most-recently active tab if any.
  effort: SessionEffortChoice
}

// PR-3: code viewer (CodeMirror) behavior. Currently the file-viewer
// modal hardcodes vscodeLight + lineNumbers + 13px. PR-3 lets the user
// flip each axis. Theme keys are enum strings so the loader can map to
// the right import lazily.
type CodeViewerThemeChoice = 'vscode-light' | 'vscode-dark' | 'auto'
interface CodeViewerSettings {
  theme: CodeViewerThemeChoice
  lineNumbers: boolean
  softWrap: boolean
  tabSize: number   // 2 | 4 | 8 in practice; clamped [1, 16]
  fontSize: number  // px, clamped [10, 22]
}

// Window & startup. `rememberWindowState` controls whether the OS-level
// window-state plugin restores the last size/position on launch (handled
// entirely in Rust via `tauri-plugin-window-state` + a denylist read at
// boot — see src-tauri/src/lib.rs::read_remember_window_state_at_boot).
// `restoreLastSessions` is read at launch time by the sessions effect.
// Both default to on (historical behavior). The toggle takes effect on
// the NEXT launch because the plugin's denylist is set at register time.
interface WindowSettings {
  alwaysOnTop: boolean
  rememberWindowState: boolean
  restoreLastSessions: boolean
}

// Phase 1 trust floor (_plans/2026-05-19-glyph-v1-phase1-trust-floor.md).
// All three send-side toggles default OFF and stay OFF unless the user
// flips them. `autoUpdateCheck` is the only passive default: when ON, the
// app fetches a public update manifest at startup but transmits nothing
// about the user. `autoUpdateApply` is the *active* gate — never silent
// in v1.0 ('ask' default). 'auto' is opt-in for users who want
// quiet upgrades; 'never' is the air-gapped escape hatch.
type AutoUpdateApply = 'never' | 'ask' | 'auto'
interface PrivacySettings {
  autoUpdateCheck: boolean
  autoUpdateApply: AutoUpdateApply
  sendCrashReports: boolean
  sendAnonymousUsage: boolean
}

// PR-3.5: editable keybindings. Scope is intentionally the actions
// routed through App's central global keydown handler - rebinding
// those is a single-site refactor. Three categories stay hard-coded
// (and are shown read-only in the editor):
//   - Ctrl+1..9 jump-to-tab: nine chords for one pattern, not worth
//     individual rebind UI.
//   - Composer-local chords (Enter, Shift+Enter, Ctrl+Enter,
//     ↑/↓ history): owned by the Composer's textarea handler, with
//     cursor-position-dependent semantics. Enter/Shift+Enter behavior
//     is already toggleable via ComposerSettings.submitOnEnter.
//   - Ctrl+F (findInSession) and Ctrl+L (clearChat): live in separate
//     handlers with sibling logic (Ctrl+G next/prev for find, undo
//     stack for the composer). Centralizing them is a future PR.
type KeybindingActionId =
  | 'newSession'
  | 'closeSession'
  | 'nextSession'
  | 'prevSession'
  | 'sessionSwitcher'
  | 'openSettings'
  | 'commandPalette'
  // PR-4: promoted into the rebindable set. The existing per-handler
  // (find: Ctrl+G next-result siblings; composer: focus-local Ctrl+L)
  // are kept as fallbacks, but the central dispatcher now routes the
  // user's chord for these too.
  | 'findInSession'
  | 'clearChat'
  // Voice polish: rebindable global hotkey that toggles dictation
  // from anywhere in the app (not just when the mic button has focus).
  // Implementation routes through a window event the Composer listens
  // to, so the voice state stays owned by the Composer.
  | 'toggleVoice'
  // Step 5d: panes — promoted out of the standalone Alt+* useEffect
  // into the rebindable system so users can re-bind these chords from
  // Settings just like any other action. Defaults match what 4b
  // shipped (Windows Terminal convention).
  | 'togglePaneZoom'
  | 'closePane'
  | 'focusPaneLeft'
  | 'focusPaneRight'
  | 'focusPaneUp'
  | 'focusPaneDown'
  | 'splitPaneRight'
  | 'splitPaneDown'
  | 'splitPaneLeft'
  | 'splitPaneUp'
// Stored as a partial map - missing entries fall back to the
// hard-coded default for that action. Keeps glyph-settings.json tiny
// for users who haven't rebound anything.
type KeybindingsSettings = Partial<Record<KeybindingActionId, string>>
// Light/dark pair that drives "follow OS preference". Both fields are
// theme ids that resolve through findBundledTheme; the pair shape lets
// the user keep a different favorite for light vs dark sessions while
// the OS toggle still works. Cleared automatically when the user picks
// a specific theme in the picker (see updateGlyphSettings).
type ThemeAutoPair = { light: string; dark: string }

interface GlyphSettings {
  // Bumped on incompatible schema changes. Missing or older versions
  // trigger a migration backup (glyph-settings.backup-<iso>.json) before
  // the in-memory upgrade is persisted. See load effect below.
  schemaVersion: number
  // PR1a (custom themes - _plans/2026-05-19-custom-themes.md):
  //   themeId       - picked theme slug (bundled in PR1a, may be a user
  //                   theme slug from app_local_data_dir/themes/ in PR3).
  //                   Replaces the legacy `theme: 'light'|'dark'|'auto'`
  //                   field; migration in the load effect derives this.
  //   themeAutoPair - optional. When set, OS pref drives which sibling
  //                   theme renders (Glyph defaults set this so the
  //                   legacy "follow OS" UX persists). Cleared when the
  //                   user picks a specific theme in the picker.
  //   themeLightnessOffset - [-10, +10]. Per-user tweak applied AFTER
  //                   the theme's palette. Mitigation for shipping
  //                   PR1a without the full editor (the Contrarian's
  //                   "users get themes but zero customization for
  //                   weeks" critique).
  themeId: string
  themeAutoPair?: ThemeAutoPair
  themeLightnessOffset: number
  statusBar: StatusBarConfig
  // Persisted drag-resized width of the right-side session sidebar (CSS
  // pixels). Optional so settings files written before M1.5 still parse
  // - the load path clamps to [MIN, MAX] and falls back to INITIAL when
  // absent.
  rightSidebarWidth?: number
  // M4: pinned Claude-native sessions, keyed by sessionId. Sessions
  // owned by Claude (under ~/.claude/projects/) can't have a `pinned`
  // boolean attached because we never write to those files; the pin
  // state lives entirely in Glyph's settings store instead. pinnedAt
  // gives us a sort key for the unified pinned section. Pins auto-evict
  // when the underlying jsonl disappears on a refresh (orphan eviction
  // in the right-sidebar effect).
  claudePins?: Record<string, { pinnedAt: number }>
  // PR-1: customization spine. All nested sections are optional so
  // older saved files parse forward-compatibly and pick up DEFAULT_*
  // on first load via the deep-merge in the load effect.
  appearance?: AppearanceSettings
  // PR-2
  typography?: TypographySettings
  layout?: LayoutSettings
  composer?: ComposerSettings
  // PR-3
  defaults?: SessionDefaultsSettings
  codeViewer?: CodeViewerSettings
  window?: WindowSettings
  // Phase 1 trust floor. Optional so existing settings files parse
  // forward-compatibly and pick up DEFAULT_PRIVACY on first load via
  // the deep-merge in the load effect.
  privacy?: PrivacySettings
  // PR-3.5: user keybinding overrides. Sparse - missing entries use
  // DEFAULT_KEYBINDINGS at lookup time.
  keybindings?: KeybindingsSettings
  // UI language. 'system' = follow OS locale; 'he'/'en' = explicit user
  // override. Optional so settings files written before i18n parse
  // forward-compatibly and pick up 'system' via the deep-merge.
  // See _plans/2026-05-17-i18n-english-rtl-preserved.md.
  language?: 'system' | 'he' | 'en'
  // Phase 3 (harness coverage v0.1): experimental opt-in to the new L1
  // dispatcher in src-tauri/src/dispatch.rs. Off by default — the legacy
  // `match msg_type` block runs unchanged. When on, every stream-json
  // line goes through normalize → typed handler, plus `rate_limit_event`
  // and any unrecognized event are surfaced instead of silently dropped.
  // Restart required (the Rust side reads this at session-spawn time).
  // See _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md.
  harness?: HarnessSettings
}

interface HarnessSettings {
  // Phase 3. Default: OFF. Restart required. The legacy `match
  // msg_type` block runs unchanged when off; when on, every line goes
  // through dispatch_stream_event. Read with `Boolean(...)`.
  useNewPipeline?: boolean
  // Phase 4. Both sub-toggles default: ON (read with `!== false`).
  // `enabled` is the master switch (no diff, no events, no pill);
  // `banner` only hides the top-bar pill while the gap list keeps
  // populating in the background. See
  // _plans/2026-05-20-phase4-drift-detector.md.
  drift?: HarnessDriftSettings
  // Phase 5. `warn` defaults: ON (read with `!== false`). Fires a
  // one-time-per-launch notice when the installed Claude CLI doesn't
  // match Glyph's pinned tested-against version. See
  // _plans/2026-05-21-phase5-safety-nets.md.
  versionMismatch?: HarnessVersionMismatchSettings
  // v0.2 #3. Default: OFF (read with `Boolean(...)`). Restart required.
  // Passes --include-hook-events on spawn so user-configured hooks
  // (PostToolUse, PreCommit, etc.) surface as notice lines in chat.
  // Most installs have no hooks; the events are background noise.
  includeHookEvents?: boolean
  // v0.2 #6. Default: OFF (read with `Boolean(...)`). Restart required.
  // Passes --include-partial-messages on spawn. Frontend currently
  // renders char-by-char via Phase 6a defensive handler; if the wire
  // shape diverges from Anthropic SDK, partial events fall to the
  // unknown-event surface for capture.
  includePartialMessages?: boolean
  // Phase 6b. `enabled` defaults: ON (read with `!== false`). When on,
  // image attachments go to claude as base64 vision blocks. Off falls
  // back to legacy @<path> + Read. Each image costs tokens; per-image
  // 5 MB cap; per-turn 8-image cap. See
  // _plans/2026-05-21-phase6b-image-vision-input.md.
  imageVision?: HarnessImageVisionSettings
  // Phase 6c. `enabled` defaults: OFF (read with `Boolean(...)`).
  // When on, every stream-json line claude emits gets appended to a
  // .jsonl under app-local-data/glyph/fixtures/. Files grow ~1 MB /
  // minute and contain everything claude sees + emits — debug only.
  fixtureCapture?: HarnessFixtureCaptureSettings
}

interface HarnessImageVisionSettings {
  enabled?: boolean
}

interface HarnessFixtureCaptureSettings {
  enabled?: boolean
}

interface HarnessDriftSettings {
  enabled?: boolean
  banner?: boolean
}

// Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): one-time-per-launch
// notice when the installed claude version doesn't match Glyph's pinned
// tested-against constant. Default true; user can suppress via the
// toggle in Settings → Claude Coverage.
interface HarnessVersionMismatchSettings {
  warn?: boolean
}

// Wire shape returned by glyph_get_claude_version. Mirrors the Rust
// ClaudeVersionInfo struct (camelCase via serde rename).
type ClaudeVersionStatus = 'match' | 'newer' | 'older' | 'unknown'

interface ClaudeVersionInfo {
  installed: string | null
  testedAgainst: string
  status: ClaudeVersionStatus
}

// Phase 4: feature-drift detector wire types. Match the
// src-tauri/src/drift.rs structs (serde rename_all = "camelCase" on the
// Gap struct so these fields arrive camelCase off the IPC channel).
type GapKind =
  | 'tool'
  | 'slashCommand'
  | 'skill'
  | 'plugin'
  | 'mcpServer'
  | 'agent'
  | 'cliVersion'
  | 'streamEventKey'

type GapStatus = 'new' | 'acknowledged' | 'wontDo'

interface FeatureGap {
  id: string
  detectedAtMs: number
  kind: GapKind
  name: string
  status: GapStatus
}

interface FeatureGapsBlob {
  schemaVersion: number
  gaps: FeatureGap[]
}
// Bump when a schema change is incompatible with the previous shape (i.e.
// requires more than a forward-compatible deep-merge with defaults).
//   1 = PR-1 spine. PR-2 added three optional sections that deep-merge
//       cleanly, so no version bump. i18n added the `language` field
//       as another optional, also no bump needed.
//   2 = PR1a of _plans/2026-05-19-custom-themes.md. The legacy
//       `theme: 'light' | 'dark' | 'auto'` field is replaced by
//       `themeId` + optional `themeAutoPair` + `themeLightnessOffset`.
//       The load effect migrates `theme` into the new fields and drops
//       it, then writes back. Backup is taken before the in-memory
//       upgrade is persisted.
const CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION = 2
const DEFAULT_STATUS_BAR: StatusBarConfig = {
  showModel: true,
  showTokens: true,
  showCost: true,
  showState: true,
  showContext: true,
  showRateLimits: true,
  showGitBranch: true,
}

// Per-model context window sizes, in tokens. Used as the denominator for
// the statusline's context-usage progress bar when claude's `system init`
// payload doesn't expose it explicitly. Values verified 2026-05-16
// against Anthropic's models.dev pricing pages - the `[1m]` Opus variant
// has the 1M-context surface, every other current model is 200K.
//
// When a model isn't in this map (custom names, future models, alias
// strings the init message hasn't fully resolved yet), the lookup
// returns null and the statusline hides the context bar rather than
// drawing a garbage percentage off a guessed denominator.
const MODEL_CONTEXT_WINDOW: Record<string, number> = {
  opus: 200_000,
  'claude-opus-4-7': 200_000,
  'claude-opus-4-7[1m]': 1_000_000,
  sonnet: 200_000,
  'claude-sonnet-4-6': 200_000,
  haiku: 200_000,
  'claude-haiku-4-5': 200_000,
  'claude-haiku-4-5-20251001': 200_000,
}
function resolveContextWindow(
  model: string | undefined | null,
  sessionContextSize: number | null | undefined
): number | null {
  if (sessionContextSize && sessionContextSize > 0) return sessionContextSize
  if (!model) return null
  const direct = MODEL_CONTEXT_WINDOW[model]
  if (direct) return direct
  // Soft match on alias substrings so "opus" prefix in a model string still
  // resolves even if the exact ID isn't pinned.
  const lower = model.toLowerCase()
  if (lower.includes('1m')) return 1_000_000
  if (lower.includes('opus') || lower.includes('sonnet') || lower.includes('haiku')) {
    return 200_000
  }
  return null
}
// PR-1: spine accent. Tailwind blue-500 - matches the visual brand
// already on screen (existing buttons use this hue) so users who don't
// open Settings see no shift on first launch after upgrade.
const DEFAULT_APPEARANCE: AppearanceSettings = {
  accentColor: '#3b82f6',
}

// PR-2: typography defaults. 15/1.6 matches the existing chat bubble
// classes (`text-[15px] leading-relaxed`) so the live wiring becomes a
// no-op visual for users who haven't touched Settings yet.
const DEFAULT_TYPOGRAPHY: TypographySettings = {
  chatFontSize: 15,
  monoFontSize: 13,
  lineHeight: 1.6,
  fontFamily: 'heebo',
  monoFontFamily: 'jetbrains-mono',
}
// PR-2: layout defaults. 12px gap matches the existing `space-y-3`
// spacing in the chat list; 56px composer min-height matches the
// roughly-2-line idle height the textarea opens at today.
const DEFAULT_LAYOUT: LayoutSettings = {
  density: 'cozy',
  composerMinHeight: 56,
}
// PR-2: composer defaults. submitOnEnter=true matches the existing
// keydown handler (Enter sends, Shift+Enter newline).
const DEFAULT_COMPOSER: ComposerSettings = {
  submitOnEnter: true,
  voiceLanguage: 'he-IL',
}

// PR-3: session defaults. 'inherit' for model + effort means the next
// tab opens with the same values as the most-recently-active tab (or
// the listed fallback if no tab is open). 'acceptEdits' for
// permissionMode preserves the historical default that prevents
// per-tool-call prompts in --print mode.
const DEFAULT_SESSION_DEFAULTS: SessionDefaultsSettings = {
  model: 'inherit',
  permissionMode: 'acceptEdits',
  effort: 'inherit',
}

// PR-3: code viewer defaults. Mirrors the hard-coded values the
// FileViewerModal used before this setting existed (vscodeLight theme,
// line numbers on, no soft wrap, 13px font). tabSize was not
// configurable previously - 4 is the JS/TS convention and a sensible
// default for the file types Glyph users typically open.
const DEFAULT_CODE_VIEWER: CodeViewerSettings = {
  theme: 'vscode-light',
  lineNumbers: true,
  softWrap: false,
  tabSize: 4,
  fontSize: 13,
}

// PR-3: window defaults. alwaysOnTop=false matches the existing Tauri
// window behavior; opt-in only.
const DEFAULT_WINDOW: WindowSettings = {
  alwaysOnTop: false,
  // Default ON for both - matches the prior behavior (Tauri's window
  // state plugin used to be implicitly persisting; sessions were
  // restored from the JSON snapshot). Turning either off is opt-out.
  rememberWindowState: true,
  restoreLastSessions: true,
}

// Phase 1 trust floor defaults. Three send-side toggles are OFF.
// autoUpdateCheck is ON because it's passive (no data transmitted about
// the user); autoUpdateApply is 'ask' because v1.0 never installs
// silently. Flip these and Glyph still works fully air-gapped.
const DEFAULT_PRIVACY: PrivacySettings = {
  autoUpdateCheck: true,
  autoUpdateApply: 'ask',
  sendCrashReports: false,
  sendAnonymousUsage: false,
}

// PR-3.5: defaults + utilities for editable keybindings.
//
// The "default" map is the canonical chord per action. The user's
// glyph-settings.json stores ONLY their overrides; missing entries
// fall through to this table at lookup time. Keep entries here in
// sync with the keydown handler in App() and with the
// KEYBINDING_ACTION_I18N_KEYS map below.
//
// Format: ordered modifier prefix (Ctrl+/Shift+/Alt+/Meta+) followed
// by the canonical key. computeChord() below must produce strings
// that match these exactly so the lookup succeeds.
const DEFAULT_KEYBINDINGS: Record<KeybindingActionId, string> = {
  newSession: 'Ctrl+T',
  closeSession: 'Ctrl+W',
  nextSession: 'Ctrl+Tab',
  prevSession: 'Ctrl+Shift+Tab',
  sessionSwitcher: 'Ctrl+P',
  openSettings: 'Ctrl+,',
  commandPalette: 'Ctrl+K',
  findInSession: 'Ctrl+F',
  clearChat: 'Ctrl+L',
  // Ctrl+Shift+M is the convention from Discord / Slack / Teams for
  // mute-toggle. Glyph repurposes it as voice-mode toggle; close
  // enough mental model (mic on/off) for muscle memory.
  toggleVoice: 'Ctrl+Shift+M',
  // Step 5d: pane chords. Alt+* matches Windows Terminal / Warp
  // conventions per the council's Outsider voice. Alt+Arrow is gated
  // at dispatch-time to skip when focus is in an editable element so
  // composer word-navigation keeps working.
  togglePaneZoom: 'Alt+Z',
  closePane: 'Alt+W',
  focusPaneLeft: 'Alt+ArrowLeft',
  focusPaneRight: 'Alt+ArrowRight',
  focusPaneUp: 'Alt+ArrowUp',
  focusPaneDown: 'Alt+ArrowDown',
  splitPaneRight: 'Alt+Shift+ArrowRight',
  splitPaneDown: 'Alt+Shift+ArrowDown',
  splitPaneLeft: 'Alt+Shift+ArrowLeft',
  splitPaneUp: 'Alt+Shift+ArrowUp',
}

// User-facing action label keys. The actual labels live in the
// `settings.keybindingsSection` namespace and are resolved with t()
// at the SettingsView call site so they flip with the active UI
// language. `as const satisfies` keeps the values as string literals
// (required by i18next's typed t()) while still enforcing that every
// KeybindingActionId appears exactly once. Keep in sync with both
// DEFAULT_KEYBINDINGS and the matching keys in src/i18n/locales.
const KEYBINDING_ACTION_I18N_KEYS = {
  newSession: 'settings:keybindingsSection.navNewSession',
  closeSession: 'settings:keybindingsSection.navCloseSession',
  nextSession: 'settings:keybindingsSection.navNext',
  prevSession: 'settings:keybindingsSection.navPrevious',
  sessionSwitcher: 'settings:keybindingsSection.navQuickSwitch',
  openSettings: 'settings:keybindingsSection.globalSettings',
  commandPalette: 'settings:keybindingsSection.globalPalette',
  findInSession: 'settings:keybindingsSection.globalFind',
  clearChat: 'settings:keybindingsSection.globalClear',
  toggleVoice: 'settings:keybindingsSection.globalToggleVoice',
  togglePaneZoom: 'settings:keybindingsSection.paneToggleZoom',
  closePane: 'settings:keybindingsSection.paneClose',
  focusPaneLeft: 'settings:keybindingsSection.paneFocusLeft',
  focusPaneRight: 'settings:keybindingsSection.paneFocusRight',
  focusPaneUp: 'settings:keybindingsSection.paneFocusUp',
  focusPaneDown: 'settings:keybindingsSection.paneFocusDown',
  splitPaneRight: 'settings:keybindingsSection.paneSplitRight',
  splitPaneDown: 'settings:keybindingsSection.paneSplitDown',
  splitPaneLeft: 'settings:keybindingsSection.paneSplitLeft',
  splitPaneUp: 'settings:keybindingsSection.paneSplitUp',
} as const satisfies Record<KeybindingActionId, string>

// Compute the canonical chord string from a KeyboardEvent. Modifiers
// are emitted in a stable order (Ctrl, Shift, Alt, Meta) so the
// serialized string matches DEFAULT_KEYBINDINGS exactly. Returns null
// when the event is just a modifier press - the editor uses this to
// wait for the "real" key while the user is still holding modifiers.
function computeChord(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const k = e.key
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') {
    return null
  }
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Ctrl')
  if (e.shiftKey) parts.push('Shift')
  if (e.altKey) parts.push('Alt')
  if (e.metaKey) parts.push('Meta')
  // Canonicalize the key portion: single ASCII letters uppercase
  // (so 'p' and 'P' both serialize as 'P'); printable punctuation
  // ('/', ',', ';') passes through verbatim; named keys (Tab, Enter,
  // ArrowUp) stay as-is.
  let keyPart = k
  if (k.length === 1 && /[a-z]/i.test(k)) {
    keyPart = k.toUpperCase()
  }
  parts.push(keyPart)
  return parts.join('+')
}

// Resolve a chord string to the matching action id, applying user
// overrides on top of DEFAULT_KEYBINDINGS. First-match wins; the
// editor warns the user about duplicate chords before saving.
function resolveAction(
  chord: string,
  bindings: KeybindingsSettings | undefined
): KeybindingActionId | null {
  for (const action of Object.keys(DEFAULT_KEYBINDINGS) as KeybindingActionId[]) {
    const effective = bindings?.[action] ?? DEFAULT_KEYBINDINGS[action]
    if (effective === chord) return action
  }
  return null
}

// (PR-4 keybinding helpers `findChordConflict` and `effectiveChord` live
// in SettingsView.tsx as `effectiveChordLocal` — the App-level copies
// were superseded when conflict detection moved into the editor.)

// PR-2: font stacks. The key choices map to a small set of curated
// stacks. Heebo + JetBrains Mono are imported in index.css; "system"
// and "consolas-system" rely on built-in OS fonts and require no
// network at runtime. Future additions (Inter, Rubik, Fira Code) need
// matching @import lines in index.css before they earn their key.
const SANS_FONT_STACKS: Record<SansFontChoice, string> = {
  heebo: '"Heebo", system-ui, -apple-system, "Segoe UI", sans-serif',
  system: 'system-ui, -apple-system, "Segoe UI", "Roboto", sans-serif',
}
const MONO_FONT_STACKS: Record<MonoFontChoice, string> = {
  'jetbrains-mono':
    '"JetBrains Mono", ui-monospace, "Cascadia Code", Consolas, monospace',
  'consolas-system':
    'Consolas, ui-monospace, "Cascadia Code", "Liberation Mono", monospace',
}
// PR-2: density -> message-list gap (CSS pixels). Curated values so the
// user picks an intent, not a number.
const DENSITY_GAP_PX: Record<DensityChoice, number> = {
  compact: 4,
  cozy: 12,
  comfortable: 20,
}

const DEFAULT_GLYPH_SETTINGS: GlyphSettings = {
  schemaVersion: CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION,
  // PR1a defaults preserve the legacy "follow OS" UX: themeAutoPair is
  // set so the matchMedia listener picks glyph-light or glyph-dark per
  // prefers-color-scheme, with themeId initialized to the light sibling
  // (the first-paint fallback before applyTheme resolves).
  themeId: FALLBACK_THEME_ID,
  themeAutoPair: { ...DEFAULT_THEME_AUTO_PAIR },
  themeLightnessOffset: 0,
  statusBar: DEFAULT_STATUS_BAR,
  rightSidebarWidth: RIGHT_SIDEBAR_INITIAL_WIDTH,
  claudePins: {},
  appearance: DEFAULT_APPEARANCE,
  typography: DEFAULT_TYPOGRAPHY,
  layout: DEFAULT_LAYOUT,
  composer: DEFAULT_COMPOSER,
  defaults: DEFAULT_SESSION_DEFAULTS,
  codeViewer: DEFAULT_CODE_VIEWER,
  window: DEFAULT_WINDOW,
  language: 'system',
  harness: { useNewPipeline: false },
}

// PR-2: preset catalog. Each preset is a typed JSON object describing
// the same raw values the user can edit by hand - picking a preset is
// just a multi-field patch through updateGlyphSettings. Code-bundled
// (not user-editable JSON files) per the council's PR-1 scope cut;
// a future v0.3+ may add user-editable preset files.
//
// Discriminated by `id` for log/analytics readability. Patches use
// Partial<GlyphSettings> so a preset only writes the keys it actually
// owns - it never resets unrelated state (e.g. claudePins).
export type GlyphPresetId =
  | 'glyph-light'
  | 'glyph-dark'
  | 'high-contrast'
  | 'catppuccin-mocha'
  | 'hebrew-reading'
// Static catalog: ids and patches only. User-facing label/description
// per preset live in `settings.appearanceSection.presetCatalog.<id>`
// (see src/i18n/locales/he.ts + en.ts) and are resolved with t() at
// the SettingsView call site so they flip with the UI language.
interface GlyphPreset {
  id: GlyphPresetId
  patch: Partial<GlyphSettings>
}
// PR1a: presets are now "theme + typography + density bundles" per the
// council resolution. Each preset patches `themeId` instead of the legacy
// `theme + accent` pair. The catppuccin-mocha preset (council blind spot:
// it was a lie - dark + purple accent, not real Catppuccin colors) now
// points at the actual Catppuccin Mocha palette via the bundled theme.
// `appearance.accentColor` stays as an explicit OVERRIDE for the few
// presets that want a custom accent (high-contrast picks pure black).
const GLYPH_PRESETS: ReadonlyArray<GlyphPreset> = [
  {
    id: 'glyph-light',
    patch: {
      themeId: 'glyph-light',
      themeAutoPair: undefined,
      appearance: { accentColor: '#3b82f6' },
      typography: DEFAULT_TYPOGRAPHY,
      layout: DEFAULT_LAYOUT,
    },
  },
  {
    id: 'glyph-dark',
    patch: {
      themeId: 'glyph-dark',
      themeAutoPair: undefined,
      appearance: { accentColor: '#3b82f6' },
      typography: DEFAULT_TYPOGRAPHY,
      layout: DEFAULT_LAYOUT,
    },
  },
  {
    id: 'high-contrast',
    patch: {
      // PR1a: high-contrast theme is deferred to PR1b (proper AAA tuning
      // + forced-colors testing needed). The preset still works as a
      // typography/density macro on top of glyph-light + a pure-black
      // accent, which delivers most of the legibility intent.
      themeId: 'glyph-light',
      themeAutoPair: undefined,
      appearance: { accentColor: '#000000' },
      typography: {
        chatFontSize: 17,
        monoFontSize: 14,
        lineHeight: 1.85,
        fontFamily: 'heebo',
        monoFontFamily: 'jetbrains-mono',
      },
      layout: { density: 'comfortable', composerMinHeight: 72 },
    },
  },
  {
    id: 'catppuccin-mocha',
    patch: {
      // Was a lie in PR-1: theme: 'dark' + accent: '#cba6f7'. Now points
      // at the real Catppuccin Mocha palette via the bundled themeId.
      // Accent override cleared so the theme's actual accent (Blue
      // #89b4fa) shines through.
      themeId: 'catppuccin-mocha',
      themeAutoPair: undefined,
      appearance: { accentColor: '#89b4fa' },
      typography: DEFAULT_TYPOGRAPHY,
      layout: DEFAULT_LAYOUT,
    },
  },
  {
    id: 'hebrew-reading',
    patch: {
      themeId: 'glyph-light',
      themeAutoPair: undefined,
      appearance: { accentColor: '#3b82f6' },
      typography: {
        chatFontSize: 17,
        monoFontSize: 14,
        lineHeight: 1.9,
        fontFamily: 'heebo',
        monoFontFamily: 'jetbrains-mono',
      },
      layout: { density: 'comfortable', composerMinHeight: 64 },
    },
  },
]

// Validate a user-supplied CSS color string before we let it touch the
// DOM or persistence. Mitigates a malicious-settings-file attack vector
// (rule 13 in the plan: no raw CSS string from disk reaches the DOM).
// CSS.supports correctly rejects nonsense like "javascript:alert(1)" and
// every non-color literal we'd care about.
function isValidCssColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  // Defense in depth: reject any value containing characters that don't
  // belong in a color literal, even if CSS.supports would also reject
  // them. Keeps the surface tight.
  if (/[<>{};()]/.test(trimmed)) return false
  try {
    return typeof CSS !== 'undefined' && CSS.supports('color', trimmed)
  } catch {
    return false
  }
}

// Patch the running document with the current appearance values. Pure
// DOM side-effect - idempotent under StrictMode's double-invoke. The
// data attribute on <html> activates the :root[data-glyph-settings]
// rules in src/index.css. Each var is set individually so we can validate
// per-key and skip a bad one without poisoning the whole layer.
function applyAppearance(appearance: AppearanceSettings | undefined): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-glyph-settings', '')
  const accent = appearance?.accentColor ?? DEFAULT_APPEARANCE.accentColor
  if (isValidCssColor(accent)) {
    root.style.setProperty('--glyph-accent', accent)
    console.info('[glyph settings] applied --glyph-accent', { value: accent })
  } else {
    console.warn('[glyph settings] rejected invalid accent color', { value: accent })
    root.style.setProperty('--glyph-accent', DEFAULT_APPEARANCE.accentColor)
  }
}

// Clamp helper - keeps a user-supplied numeric setting inside a safe
// range. We accept the user's value if it's a finite number AND inside
// [min, max]; otherwise we substitute `fallback`. NaN and Infinity from
// hand-edited settings.json or a malicious file are rejected here.
function clampSettingNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  if (value < min) return min
  if (value > max) return max
  return value
}

// PR-2: apply typography values to the runtime DOM. Overrides the
// Tailwind `@theme` family vars (so every existing `font-sans` /
// `font-mono` utility class flips at once - no JSX changes needed)
// and writes our own `--glyph-font-size-chat`, `--glyph-font-size-mono`,
// `--glyph-line-height` for elements that opt in via the
// `.glyph-chat-bubble` class.
function applyTypography(typography: TypographySettings | undefined): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-glyph-settings', '')
  const sansKey: SansFontChoice =
    typography?.fontFamily &&
    Object.prototype.hasOwnProperty.call(SANS_FONT_STACKS, typography.fontFamily)
      ? typography.fontFamily
      : DEFAULT_TYPOGRAPHY.fontFamily
  const monoKey: MonoFontChoice =
    typography?.monoFontFamily &&
    Object.prototype.hasOwnProperty.call(MONO_FONT_STACKS, typography.monoFontFamily)
      ? typography.monoFontFamily
      : DEFAULT_TYPOGRAPHY.monoFontFamily
  const chatPx = clampSettingNumber(typography?.chatFontSize, 11, 22, DEFAULT_TYPOGRAPHY.chatFontSize)
  const monoPx = clampSettingNumber(typography?.monoFontSize, 9, 20, DEFAULT_TYPOGRAPHY.monoFontSize)
  const lh = clampSettingNumber(typography?.lineHeight, 1.2, 2.2, DEFAULT_TYPOGRAPHY.lineHeight)
  // Override Tailwind v4 @theme vars - flips every font-sans / font-mono
  // utility class across the app at once.
  root.style.setProperty('--font-sans', SANS_FONT_STACKS[sansKey])
  root.style.setProperty('--font-mono', MONO_FONT_STACKS[monoKey])
  // Our own vars for opt-in elements (chat bubbles, code blocks).
  root.style.setProperty('--glyph-font-size-chat', `${chatPx}px`)
  root.style.setProperty('--glyph-font-size-mono', `${monoPx}px`)
  root.style.setProperty('--glyph-line-height', String(lh))
  console.info('[glyph settings] applied typography', {
    sans: sansKey,
    mono: monoKey,
    chatPx,
    monoPx,
    lineHeight: lh,
  })
}

// Apply runtime window settings. Only `alwaysOnTop` has a JS-side effect;
// `rememberWindowState` is owned by tauri-plugin-window-state in Rust and
// `restoreLastSessions` is read at load time by the sessions effect.
// Fire-and-forget because the Tauri call is async.
function applyWindow(win: WindowSettings | undefined): void {
  if (typeof window === 'undefined') return
  const target = win?.alwaysOnTop ?? DEFAULT_WINDOW.alwaysOnTop
  try {
    const w = getCurrentWebviewWindow()
    w.setAlwaysOnTop(target).catch((e) => {
      console.warn('[glyph settings] setAlwaysOnTop failed', e)
    })
    console.info('[glyph settings] applied window', { alwaysOnTop: target })
  } catch (e) {
    console.warn('[glyph settings] applyWindow error', e)
  }
}

// Read the SOURCE window's current inner size in physical pixels.
// Passed to `glyph_spawn_session_window` so popped-out windows match
// the size of the window they were torn from, instead of resetting to
// the spare's build-time 900x700 default. PhysicalSize maps cleanly
// onto Rust's (u32, u32) via serde — no DPI conversion needed here
// because Rust uses the same coordinate space (PhysicalSize) on the
// new window's set_size / builder.inner_size call. Returns null on
// any failure; the Rust side falls back to its 900x700 default in
// that case rather than blocking the pop-out.
async function readSourceInnerSizePhysical(): Promise<[number, number] | null> {
  try {
    const w = getCurrentWebviewWindow()
    const sz = await w.innerSize()
    return [Math.round(sz.width), Math.round(sz.height)]
  } catch (e) {
    console.warn('[glyph window] readSourceInnerSizePhysical failed', e)
    return null
  }
}

// Module-level cache for the source window's inner size in physical
// pixels. Populated on app mount and refreshed by the resize listener
// effect inside App. The drag-out pop-out paths read this synchronously
// (no await) so the spawn pipeline doesn't pay a ~5-15ms IPC round-
// trip per gesture — that latency was the difference between Rust's
// follow loop having time to draw a few frames vs. JS dragend racing
// in first and the loop exiting before the user could see anything.
// Reset to null on resize so a stale value can never feed a spawn.
let cachedSourceInnerSize: [number, number] | null = null
async function refreshSourceInnerSizeCache(): Promise<void> {
  cachedSourceInnerSize = await readSourceInnerSizePhysical()
}

// PR-2: apply layout & density values to the runtime DOM. `density`
// maps to the message-list gap; `composerMinHeight` is consumed by the
// composer wrapper's inline-style fallback (the wrapper sets the var
// on itself when it mounts).
function applyLayout(layout: LayoutSettings | undefined): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-glyph-settings', '')
  const densityKey: DensityChoice =
    layout?.density && Object.prototype.hasOwnProperty.call(DENSITY_GAP_PX, layout.density)
      ? layout.density
      : DEFAULT_LAYOUT.density
  const composerMin = clampSettingNumber(
    layout?.composerMinHeight,
    36,
    200,
    DEFAULT_LAYOUT.composerMinHeight
  )
  root.style.setProperty('--glyph-density-gap', `${DENSITY_GAP_PX[densityKey]}px`)
  root.style.setProperty('--glyph-composer-min', `${composerMin}px`)
  console.info('[glyph settings] applied layout', {
    density: densityKey,
    composerMin,
  })
}

// Cap the archive at 100 unpinned entries. Pinned entries are immune to
// eviction per the council's silent-data-loss critique - pinning an
// item the cap would otherwise evict shouldn't quietly lose it. Always
// preserves order within each partition (caller sorts).
const ARCHIVE_UNPINNED_CAP = 100
function capArchive(entries: Session[]): Session[] {
  const pinned = entries.filter((e) => e.pinned)
  const unpinned = entries
    .filter((e) => !e.pinned)
    .slice(0, ARCHIVE_UNPINNED_CAP)
  return [...pinned, ...unpinned]
}

// Resolve the active theme id, honoring an optional auto-pair against
// prefers-color-scheme. Themes are flat siblings (no mode axis) so
// resolution is the entire path between the user's setting and the
// rendered palette.
function resolveThemeId(
  themeId: string,
  autoPair: ThemeAutoPair | undefined
): string {
  if (autoPair && typeof window !== 'undefined' && window.matchMedia) {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
    return dark ? autoPair.dark : autoPair.light
  }
  return themeId
}

// Parse a #rrggbb or #rgb hex literal into 8-bit RGB. Returns null for any
// other CSS color shape (rgb(), rgba(), hsl(), oklch(), system tokens) -
// the window-bg sync just skips itself if it can't parse; the OS brush
// stays at its last value. Flash protection only matters during theme
// swaps among hex-defined bundled palettes, so the degradation is fine.
function parseHexToRGB(value: string): [number, number, number] | null {
  const m = value.trim().match(/^#([0-9a-fA-F]{3,8})$/)
  if (!m) return null
  let hex = m[1]
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
  if (hex.length !== 6 && hex.length !== 8) return null
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null
  return [r, g, b]
}

// QA finding (sidebar-resize flash): re-push the active theme's bg-0
// to both WebView2's DefaultBackgroundColor (via Tauri's setBackgroundColor)
// AND the Win32 hbrBackground (via glyph_set_window_class_bg + the
// in-rust InvalidateRect from 29a4f4e) RIGHT BEFORE a window-resize
// operation that's about to expose new screen area.
//
// applyTheme already does both calls on theme change, but the user-
// reported white flash on sidebar toggle (NOT on theme switch) shows
// that WebView2's DefaultBackgroundColor sometimes stays stale even
// though the Tauri call "succeeded" - likely a race between
// setBackgroundColor's IPC completion and the WebView2 controller
// actually applying the color. Re-pushing immediately before the
// sidebar's SetWindowPos loop closes that race window.
//
// Reads --glyph-bg-0 off <html>'s computed style (the inline-style
// applyTheme wrote). Returns a promise that resolves when both Tauri
// + Rust calls have completed so the caller can await it before
// dispatching the resize.
async function refreshWindowBgForActiveTheme(): Promise<void> {
  if (typeof document === 'undefined') return
  // QA finding (round 4): use --glyph-bg-1 instead of bg-0 here so
  // the three paint layers (Win32 brush, WebView2 default, HTML body)
  // all match the CHAT SURFACE color rather than the window color.
  // The previous bg-0 choice exposed a bg-0/bg-1 contrast during the
  // 1-frame HTML-reflow lag at sidebar resize. body bg in index.css
  // is also updated to bg-1 - all three layers synchronized.
  const bg1 = getComputedStyle(document.documentElement)
    .getPropertyValue('--glyph-bg-1')
    .trim()
  const rgb = parseHexToRGB(bg1)
  if (!rgb) {
    console.info('[glyph theme] refreshWindowBgForActiveTheme skipped', {
      reason: 'bg-1 not hex',
      value: bg1,
    })
    return
  }
  const [r, g, b] = rgb
  try {
    await getCurrentWebviewWindow().setBackgroundColor([r, g, b, 255])
    await invoke('glyph_set_window_class_bg', { r, g, b })
    console.info('[glyph theme] refreshWindowBgForActiveTheme done', { r, g, b })
  } catch (e) {
    console.warn('[glyph theme] refreshWindowBgForActiveTheme failed', e)
  }
}

// HSL-space lightness shift. Used by applyTheme's lightness-offset knob
// (PR1a stranding-mitigation) and by accent-hover derivation when the
// user sets an explicit accent override. Operates only on hex literals;
// rgba/hsl/oklch values pass through unchanged so semi-transparent slots
// (hover-overlay, scrim) stay stable.
//
// offsetPercent is a percentage-point delta in [-100, +100]: +5 means
// "5pp lighter" (closer to 100% L), -5 means "5pp darker". OKLCH would be
// more perceptually correct but adds noticeable bundle weight for a knob
// that's primarily cosmetic.
function shiftLightness(value: string, offsetPercent: number): string {
  if (offsetPercent === 0) return value
  const rgb = parseHexToRGB(value)
  if (!rgb) return value
  const [r8, g8, b8] = rgb
  const r = r8 / 255
  const g = g8 / 255
  const b = b8 / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l0 = (max + min) / 2
  let s: number
  let h: number
  if (max === min) {
    s = 0
    h = 0
  } else {
    const d = max - min
    s = l0 > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0)
        break
      case g:
        h = (b - r) / d + 2
        break
      default:
        h = (r - g) / d + 4
    }
    h /= 6
  }
  const l1 = Math.max(0, Math.min(1, l0 + offsetPercent / 100))
  const hue2rgb = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  let r1: number
  let g1: number
  let b1: number
  if (s === 0) {
    r1 = l1
    g1 = l1
    b1 = l1
  } else {
    const q = l1 < 0.5 ? l1 * (1 + s) : l1 + s - l1 * s
    const p = 2 * l1 - q
    r1 = hue2rgb(p, q, h + 1 / 3)
    g1 = hue2rgb(p, q, h)
    b1 = hue2rgb(p, q, h - 1 / 3)
  }
  const toHex = (v: number): string =>
    Math.round(v * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`
}

// Pick a sensible foreground for text on top of an arbitrary accent. The
// theme's bundled palette provides accent-fg explicitly; this helper only
// fires when the user sets an accent OVERRIDE that has no paired fg.
// WCAG 2.x relative-luminance formula.
function pickAccentFg(accent: string): string {
  const rgb = parseHexToRGB(accent)
  if (!rgb) return '#ffffff'
  const channel = (c: number): number => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  const [r, g, b] = rgb
  const lum = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  return lum > 0.5 ? '#0e0e12' : '#ffffff'
}

// Slot classification for lightness-offset routing. Surfaces get +offset
// (lighter at positive values), text gets -offset (so contrast stays
// roughly stable). Accent and code-syntax slots are untouched so theme
// identity is preserved across the slider range.
function isSurfaceSlot(slot: SlotKey): boolean {
  return (
    slot === 'bg-0' ||
    slot === 'bg-1' ||
    slot === 'bg-2' ||
    slot === 'bg-3' ||
    slot === 'chrome-titlebar-bg' ||
    slot === 'chrome-tab-active-bg' ||
    slot === 'chrome-tab-inactive-bg' ||
    slot === 'chrome-status-bg' ||
    slot === 'code-bg' ||
    slot === 'code-inline-bg'
  )
}
function isTextSlot(slot: SlotKey): boolean {
  return (
    slot === 'fg-1' || slot === 'fg-2' || slot === 'fg-3' || slot === 'code-fg'
  )
}

// PR-polish: resolve a CodeMirror Extension from a theme's
// codeMirrorThemeKey. Six bundled keys map 1:1 to installed @uiw
// packages (dracula, nord, tokyo-night, tokyo-night-day, gruvbox-dark,
// solarized-light/dark). The rest fall back to vscode-light /
// vscode-dark via the `appearance` argument so the code viewer still
// flips correctly per theme.
//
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

// Apply a resolved theme to the document. Replaces the legacy applyTheme
// (which only knew light | dark | auto). Now takes the full picker state
// plus the accent override and lightness offset.
//
// Responsibilities, in order:
//   1. Resolve themeId via the auto-pair if set.
//   2. Look up the bundled palette; fall back to glyph-light if unknown
//      (e.g. a user theme slug from PR3 that's not yet on disk).
//   3. Write every --glyph-* slot to inline style on <html>, applying
//      surface +offset / text -offset lightness shift.
//   4. Transitional PR1a behavior: also override --color-white and
//      --color-gray-* so existing bg-surface-0 / bg-gray-* JSX flips per
//      theme until PR1b's codemod replaces those classes.
//   5. Add/remove .dark on <html> matching the resolved theme's
//      appearance. Existing `dark:` utility sites keep working.
//   6. Sync the Tauri window's setBackgroundColor + Win32 hbrBackground
//      to the theme's bg-0 so the sidebar toggle's per-frame window
//      resize doesn't expose a stale strip.
//   7. Emit one namespaced log per apply (rule 14).
function applyTheme(
  themeId: string,
  autoPair: ThemeAutoPair | undefined,
  lightnessOffset: number,
  accentOverride: string | undefined,
  userThemes: readonly ThemeMeta[] = []
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const inputThemeId = themeId
  const fromAutoPair = !!autoPair
  const resolved = resolveThemeId(themeId, autoPair)
  const theme: ThemeMeta =
    findThemeInCatalog(resolved, userThemes) ?? findBundledTheme(FALLBACK_THEME_ID)!

  const clampedOffset = clampSettingNumber(lightnessOffset, -10, 10, 0)

  const overrideValid =
    accentOverride !== undefined &&
    accentOverride !== null &&
    accentOverride !== '' &&
    isValidCssColor(accentOverride)
  const effectiveAccent = overrideValid
    ? (accentOverride as string)
    : theme.palette.accent
  const effectiveAccentHover = overrideValid
    ? shiftLightness(
        accentOverride as string,
        theme.appearance === 'dark' ? +8 : -8
      )
    : theme.palette['accent-hover']
  const effectiveAccentFg = overrideValid
    ? pickAccentFg(accentOverride as string)
    : theme.palette['accent-fg']

  root.setAttribute('data-glyph-settings', '')
  root.setAttribute('data-glyph-theme', resolved)

  // Walk the full slot list. Each slot routes through one of: accent
  // override (3 slots), surface lightness shift, text lightness shift,
  // or passthrough. focus-ring follows the effective accent when
  // overridden so the keyboard-focus outline stays consistent.
  for (const slot of SLOT_KEYS) {
    let value: string
    if (slot === 'accent') value = effectiveAccent
    else if (slot === 'accent-hover') value = effectiveAccentHover
    else if (slot === 'accent-fg') value = effectiveAccentFg
    else if (slot === 'focus-ring' && overrideValid) value = effectiveAccent
    else if (isSurfaceSlot(slot))
      value = shiftLightness(theme.palette[slot], clampedOffset)
    else if (isTextSlot(slot))
      value = shiftLightness(theme.palette[slot], -clampedOffset)
    else value = theme.palette[slot]
    // QA finding (critical): the documented security model in
    // _plans/2026-05-19-custom-themes.md lists "Per-value CSS.supports
    // at apply time" as the final gate. The earlier validators
    // (parseUserTheme regex, isValidThemeColor) are permissive enough
    // to let malformed values through that the browser's CSS parser
    // refuses. Without this check those values land as inline-style
    // and the slot silently goes invalid.
    if (typeof CSS === 'undefined' || CSS.supports('color', value)) {
      root.style.setProperty(`--glyph-${slot}`, value)
    } else {
      console.warn('[glyph theme] CSS.supports rejected value', {
        slot,
        value,
        themeId: theme.id,
      })
    }
  }

  // PR1b finish: removed the transitional --color-white / --color-gray-*
  // rebinding here once the JSX codemod moved every neutral utility class
  // (bg-white, bg-gray-*, text-gray-*, border-gray-*, divide-gray-*) onto
  // the semantic class layer (bg-surface-*, text-fg-*, border-default /
  // border-strong, divide-border-default). The Contrarian's "permanent
  // trap" concern is closed: nothing in JSX reads from Tailwind's neutral
  // palette anymore, so we no longer need to override those vars per theme.
  // The @theme block in src/index.css resolves bg-surface-0 -> --glyph-bg-0
  // directly; one var write per slot in the loop above is the entire
  // application surface.

  if (theme.appearance === 'dark') root.classList.add('dark')
  else root.classList.remove('dark')

  // Window-bg sync (titlebar + WebView2 + Win32 hbrBackground).
  // QA finding (round 4): reads bg-1 (chat surface) not bg-0 (window).
  // The body bg in index.css is also pointed at bg-1 so all three
  // paint layers (Win32 brush -> WebView2 default -> HTML body) match
  // the chat surface color. This makes the 1-frame HTML-reflow lag
  // at sidebar-resize invisible because every layer agrees on the
  // color that will end up filling the new area once layout settles.
  const bgRGB = parseHexToRGB(
    shiftLightness(theme.palette['bg-1'], clampedOffset)
  )
  if (bgRGB) {
    const [r, g, b] = bgRGB
    const tauriBg: [number, number, number, number] = [r, g, b, 255]
    getCurrentWebviewWindow()
      .setBackgroundColor(tauriBg)
      .catch((e) => {
        console.error('[glyph theme] setBackgroundColor failed:', e)
      })
    invoke('glyph_set_window_class_bg', { r, g, b }).catch((e) => {
      console.error('[glyph theme] glyph_set_window_class_bg failed:', e)
    })
  }

  console.info('[glyph theme] applied', {
    input: inputThemeId,
    resolved,
    fromAutoPair,
    appearance: theme.appearance,
    family: theme.family,
    codeMirrorThemeKey: theme.codeMirrorThemeKey,
    lightnessOffset: clampedOffset,
    accentOverride: overrideValid ? accentOverride : null,
  })
}

// Apply a language choice. Resolves 'system' to the navigator locale,
// changes the active i18next language (if different), and updates
// <html lang>/<html dir> so the whole UI flips along. Idempotent: a
// no-op if the resolved language already matches i18n's current state.
//
// Called from the settings load effect (initial boot) AND from
// updateGlyphSettings whenever `language` changes from the UI. See
// _plans/2026-05-17-i18n-english-rtl-preserved.md.
function applyLanguage(choice: LanguageChoice | undefined): void {
  if (typeof document === 'undefined') return
  const resolved: ActiveLanguage = resolveActiveLanguage(choice)
  const direction = directionFor(resolved)
  const previousDirection = document.documentElement.getAttribute('dir')
  const previousLang = document.documentElement.getAttribute('lang')

  document.documentElement.setAttribute('lang', resolved)
  document.documentElement.setAttribute('dir', direction)

  if (i18n.language !== resolved) {
    i18n.changeLanguage(resolved).catch((e) => {
       
      console.error('[glyph i18n] changeLanguage failed:', e)
    })
  }

  console.info('[glyph i18n dir]', {
    choice: choice ?? 'system',
    resolved,
    direction,
    previousDirection,
    previousLang,
  })
}

// First-strong-character rule (Unicode Bidirectional Algorithm). Walks
// the string and returns whichever script's first strong char comes
// first: Hebrew/Arabic → 'rtl', basic Latin letter → 'ltr'. Falls back
// to 'ltr' when the string has only digits/punctuation/symbols. This
// matches HTML's `dir="auto"` and the standalone detectDir() in
// FindBar.tsx so transcript lines and find-bar snippets agree on the
// same direction for the same text.
function detectDir(text: string): 'rtl' | 'ltr' {
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    // Strong RTL: Hebrew (U+0590-05FF), Arabic (U+0600-06FF)
    if ((code >= 0x0590 && code <= 0x05ff) || (code >= 0x0600 && code <= 0x06ff)) return 'rtl'
    // Strong LTR: basic Latin letters
    if ((code >= 0x0041 && code <= 0x005a) || (code >= 0x0061 && code <= 0x007a)) return 'ltr'
  }
  return 'ltr'
}

// Tailwind classes for in-session find highlights. Two visual states:
// every match gets the "other" style, the currently-active one (the
// `N` in the bar's "N / total" counter) gets the louder style. Pulled
// out as constants so the rehype plugin and HighlightedText agree.
//
// IMPORTANT: these literal class strings must live in App.tsx so the
// Tailwind v4 scanner picks them up - the rehype plugin uses them via
// imports, but Tailwind doesn't follow imports. Referencing them here
// in source guarantees the utilities exist in the final CSS bundle.
//
// Color strategy: per index.css, neutral gray-* utilities auto-flip in
// dark mode via CSS variable overrides; ACCENT palettes (yellow / sky)
// do NOT flip. So `bg-yellow-200` + an inherited gray text color reads
// fine in light mode but becomes LIGHT-on-LIGHT in dark - unreadable.
// Pin a dark text color on the yellow ground explicitly. For the active
// mark a slightly more saturated yellow is used in dark mode so the
// non-active matches read distinctly against the surrounding dark
// transcript surface.
const FIND_MARK_OTHER_CLASS =
  'glyph-find-mark bg-yellow-200 text-fg-1 dark:bg-amber-300 dark:text-fg-1 rounded-sm px-0.5'
const FIND_MARK_ACTIVE_CLASS =
  'glyph-find-mark glyph-find-mark-active bg-sky-500 text-white ring-2 ring-sky-300 dark:ring-sky-400 rounded-sm px-0.5'

// HighlightedText splits a plain text string into a sequence of text +
// <mark> spans based on engine-supplied match indices. Each mark carries
// data-message-id / data-field / data-local-index so the find bar's
// scroll-into-view can target a specific match.
//
// `matches` is the subset of the session's matches that fall within this
// (message, field). They're expected in document order. Out-of-range or
// overlapping matches are silently dropped (defensive - shouldn't happen
// with a well-behaved engine).
//
// `activeLocalIndex` (optional) marks one match as the "current" one.
//
// `lineOffset` is the absolute character offset of this text snippet
// inside the larger field. Used when rendering line-by-line: a 5-line
// shell.stdout has 5 calls to HighlightedText, each with its own
// lineOffset, and matches with start/end inside the offset range get
// rendered on that line.
function HighlightedText({
  text,
  matches,
  activeLocalIndex,
  messageId,
  field,
  lineOffset = 0,
}: {
  text: string
  matches: FindMatch[]
  activeLocalIndex: number | null
  messageId: string
  field: FindField
  lineOffset?: number
}): ReactNode {
  if (matches.length === 0) return text
  // Bound the matches we render here to this text slice.
  const localEnd = lineOffset + text.length
  const inRange = matches.filter(
    (m) => m.start >= lineOffset && m.end <= localEnd
  )
  if (inRange.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  for (const m of inRange) {
    const start = m.start - lineOffset
    const end = m.end - lineOffset
    if (start < cursor) continue // overlapping match - drop
    if (start > cursor) parts.push(text.slice(cursor, start))
    const isActive = activeLocalIndex === m.localIndex
    parts.push(
      <mark
        key={`m-${m.localIndex}`}
        data-message-id={messageId}
        data-field={field}
        data-local-index={m.localIndex}
        data-active={isActive ? 'true' : 'false'}
        className={isActive ? FIND_MARK_ACTIVE_CLASS : FIND_MARK_OTHER_CLASS}
      >
        {text.slice(start, end)}
      </mark>
    )
    cursor = end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

// Hebrew-first locale helpers. We default everything that touches dates
// and large counts to `he-IL` so the soul of "Hebrew-first" extends past
// just RTL alignment - numbers get the right grouping, dates use the
// dd.mm.yyyy convention, weekdays render in Hebrew, etc. Token counts
// keep the k/M short-scale (universal in tech UIs) but the underlying
// `.toLocaleString` calls route through `he-IL` so the comma-vs-period
// thousand separator matches the user's region.
const HE_LOCALE = 'he-IL'
const HE_DATE_FMT = new Intl.DateTimeFormat(HE_LOCALE, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const HE_NUMBER_FMT = new Intl.NumberFormat(HE_LOCALE)
function formatHebrewDate(ts: number | undefined | null): string {
  if (!ts) return '-'
  try {
    return HE_DATE_FMT.format(new Date(ts))
  } catch {
    return new Date(ts).toLocaleString(HE_LOCALE)
  }
}
// Relative time formatter for archive rows ("לפני 5 דקות", "אתמול",
// "לפני שעה"). For items older than a week we fall back to the absolute
// date - relative-time grammar in Hebrew gets awkward past that ("לפני
// שלושה שבועות" is fine, "לפני 17 שבועות" reads worse than the date
// itself). numeric: 'auto' produces "אתמול"/"מחר" instead of "לפני יום
// אחד"/"בעוד יום אחד" for the day-scale.
const HE_RELATIVE_FMT = new Intl.RelativeTimeFormat(HE_LOCALE, {
  numeric: 'auto',
})
function formatHebrewRelativeTime(ts: number | undefined | null): string {
  if (!ts) return '-'
  const diffMs = ts - Date.now()
  const absMs = Math.abs(diffMs)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  const week = 7 * day
  if (absMs < minute)
    return HE_RELATIVE_FMT.format(Math.round(diffMs / 1000), 'second')
  if (absMs < hour)
    return HE_RELATIVE_FMT.format(Math.round(diffMs / minute), 'minute')
  if (absMs < day)
    return HE_RELATIVE_FMT.format(Math.round(diffMs / hour), 'hour')
  if (absMs < week)
    return HE_RELATIVE_FMT.format(Math.round(diffMs / day), 'day')
  return formatHebrewDate(ts)
}
function formatHebrewNumber(n: number): string {
  return HE_NUMBER_FMT.format(n)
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

function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

// Single funnel for every "open in system browser" click. Tauri 2's WebView
// silently drops <a target="_blank"> navigation, so anchors are wired to call
// this instead. Logs at dispatch + resolve/reject so a silent failure is
// always traceable from devtools.
async function openExternal(url: string | undefined | null, source: string) {
  if (!url) {
    console.warn('[glyph external-link] skipped: empty url', { source })
    return
  }
  console.info('[glyph external-link] open', { url, source })
  try {
    await openUrl(url)
    console.info('[glyph external-link] opened', { url, source })
  } catch (err) {
    console.error('[glyph external-link] failed', { url, source, err })
  }
}

// Set by App via a useEffect that mirrors currentWindowAccountId. Read
// inside newSession() so freshly-created tabs immediately carry the
// right accountId in React state — without this, new sessions live
// with accountId=undefined until the backend save_sessions backstop
// stamps the disk AND a future load runs fromPersisted, meaning the
// per-tab dot indicator silently misses the current run.
//
// Module-level mutable so the existing 14 newSession() call sites
// don't have to change. App refreshes it from inside a hook so the
// value is always current to the window's bound account.
let __currentWindowAccountIdForNewSession: string | undefined = undefined
// Sibling slot for the per-session workspace. Same pattern: App
// mirrors its globalDefaultWorkspace state into this slot so freshly-
// created tabs inherit the most-recently-picked workspace. Independent
// of __currentWindowAccountIdForNewSession because workspaces are
// orthogonal to accounts.
let __defaultWorkspaceForNewSession: string | null = null

function newSession(index: number): Session {
  return {
    uid: crypto.randomUUID(),
    accountId: __currentWindowAccountIdForNewSession,
    workspaceCwd: __defaultWorkspaceForNewSession,
    claudeSessionId: null,
    // Localized default title — UI language determines "Session N" vs
    // "שיחה N". The load-time counter regex matches both prefixes so
    // sessions persisted in one language hydrate the counter when
    // reopened in the other.
    title: i18n.t('chrome:tabs.defaultTitle', { n: index }),
    messages: [],
    totalCost: 0,
    totalTokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    model: '-',
    selectedModel: null,
    // acceptEdits as default so tool calls (WebSearch, WebFetch, Read, Edit) run
    // without a per-call permission prompt - those prompts don't work in --print
    // mode. Users can switch to "Default" for stricter per-action confirmation.
    permissionMode: 'acceptEdits',
    effort: null,
    selectedAgent: null,
    agentPinned: false,
    isStreaming: false,
    error: null,
    queue: [],
    slashCommands: [],
    skills: [],
    agents: [],
    plugins: [],
    mcpServers: [],
    streamStartedAt: null,
    liveTokens: null,
    goal: null,
  }
}

// The install-global inventory the palette draws from. We keep it identical
// in shape to the matching Session fields so a session can be passed directly
// or an aggregated view across sessions can be synthesised in App.
type PaletteInventory = Pick<
  Session,
  'slashCommands' | 'skills' | 'agents' | 'plugins' | 'mcpServers'
>

// Build the deduped, categorised palette for the `/` typeahead. Items are
// ordered by category (commands → skills → agents → plugins → mcp), and
// within each category by name. Duplicate values across categories are
// dropped, preferring the higher-priority category (commands outrank skills
// which outrank agents, etc.) so a name that appears in two inventories
// surfaces only once.
function buildPaletteItems(inv: PaletteInventory): PaletteItem[] {
  const seen = new Set<string>()
  const out: PaletteItem[] = []
  const push = (value: string, kind: PaletteKind) => {
    if (!value || seen.has(value)) return
    seen.add(value)
    // Strip the `namespace:` prefix from the display label so the user sees the
    // bare command name; the namespace is conveyed by the kind badge instead.
    const colon = value.indexOf(':')
    const label = colon === -1 ? value : value.slice(colon + 1)
    // Description sources by kind:
    //   command → hand-maintained COMMAND_DESCRIPTIONS map
    //   agent   → AGENT_INFO map; prefixed with ⚠ when the agent has a caveat
    //             (e.g. Explore is designed for delegation, not direct convo)
    //   skill / plugin / mcp → no metadata source today (init payload doesn't
    //             ship descriptions for them)
    let description: string | undefined
    if (kind === 'command') {
      description = COMMAND_DESCRIPTIONS[value]
    } else if (kind === 'agent') {
      const info = AGENT_INFO[value]
      if (info) {
        description = info.caveat ? `⚠ ${info.description}` : info.description
      }
    }
    out.push({ value, label, kind, description })
  }
  const sorted = (arr: string[]) => [...arr].sort((a, b) => a.localeCompare(b))
  // Always merge the canonical built-in list with the live inventory: the
  // init `slash_commands` array omits many real built-ins (e.g. /btw, /help,
  // /agents) so relying on it alone gives users a partial palette. The set
  // dedupes overlapping entries while preserving custom user-installed names.
  const commands = Array.from(
    new Set([...BASELINE_SLASH_COMMANDS, ...inv.slashCommands])
  )
  sorted(commands).forEach((v) => push(v, 'command'))
  sorted(inv.skills).forEach((v) => push(v, 'skill'))
  sorted(inv.agents).forEach((v) => push(v, 'agent'))
  sorted(inv.plugins).forEach((v) => push(v, 'plugin'))
  sorted(inv.mcpServers).forEach((v) => push(v, 'mcp'))
  return out
}

// Aliases (opus / sonnet / haiku) auto-track the latest model in each family
// per `claude --help`. Pinned versions are spelled out. Three "(current)"
// labels in a flat list was confusing - leaving the alias unadorned makes the
// distinction clear: bare name = whatever Anthropic latest, explicit ID =
// pinned to that release.
// The "Default" entry is a meta-choice (let claude pick); its label is
// resolved via i18n at render time using the same approach the locale
// picker uses for sessionModels.systemDefault.
function modelChoices(): Array<{ value: string; label: string }> {
  return [
    { value: '', label: i18n.t('chat:toolbar.modelDefault') },
    { value: 'opus', label: 'Opus' },
    { value: 'claude-opus-4-7', label: 'Opus 4.7' },
    { value: 'claude-opus-4-7[1m]', label: 'Opus 4.7 · 1M context' },
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
    { value: 'haiku', label: 'Haiku' },
    { value: 'claude-haiku-4-5', label: 'Haiku 4.5' },
  ]
}

// Matches the 5 modes in Claude Code's mode picker (the icons + friendly labels).
// We map them to the CLI's `--permission-mode` values internally. Labels +
// descriptions live in the chat:toolbar / chat:toolbar.permDesc keys.
function permissionChoices(): Array<{
  value: PermissionMode
  icon: string
  label: string
  description: string
}> {
  return [
    {
      value: 'default',
      icon: '✋',
      label: i18n.t('chat:toolbar.permAsk'),
      description: i18n.t('chat:toolbar.permAskDesc'),
    },
    {
      value: 'acceptEdits',
      icon: '✏️',
      label: i18n.t('chat:toolbar.permAcceptEdits'),
      description: i18n.t('chat:toolbar.permAcceptEditsDesc'),
    },
    {
      value: 'plan',
      icon: '📋',
      label: i18n.t('chat:toolbar.permPlan'),
      description: i18n.t('chat:toolbar.permPlanDesc'),
    },
    {
      value: 'auto',
      icon: '⚡',
      label: i18n.t('chat:toolbar.permAuto'),
      description: i18n.t('chat:toolbar.permAutoDesc'),
    },
    {
      value: 'bypassPermissions',
      icon: '🔓',
      label: i18n.t('chat:toolbar.permBypass'),
      description: i18n.t('chat:toolbar.permBypassDesc'),
    },
  ]
}

// `--effort` controls how hard Claude thinks before responding. null = default.
function effortChoices(): Array<{ value: Effort | null; label: string }> {
  return [
    { value: null, label: i18n.t('chat:toolbar.effortDefault') },
    { value: 'low', label: i18n.t('chat:toolbar.effortLow') },
    { value: 'medium', label: i18n.t('chat:toolbar.effortMedium') },
    { value: 'high', label: i18n.t('chat:toolbar.effortHigh') },
    { value: 'xhigh', label: i18n.t('chat:toolbar.effortXHigh') },
    { value: 'max', label: i18n.t('chat:toolbar.effortMax') },
  ]
}

function AttachmentChip({
  attachment,
  size = 'md',
  onRemove,
  visionEnabled,
}: {
  attachment: Attachment
  size?: 'sm' | 'md'
  onRemove?: () => void
  // Phase 6b: when an image attachment will go to claude as a vision
  // content block (Settings → Claude Coverage → image vision is on),
  // surface a tiny "vision" badge so the user can tell at a glance
  // which files are being sent as pixels vs. as @<path> references.
  // Only meaningful when attachment.kind === 'image'; ignored otherwise.
  visionEnabled?: boolean
}) {
  const dim = size === 'sm' ? 'w-12 h-12' : 'w-16 h-16'
  const renderPreview = () => {
    if (attachment.kind === 'image' && attachment.previewUrl) {
      return (
        <img
          src={attachment.previewUrl}
          alt=""
          className={`${dim} object-cover rounded`}
        />
      )
    }
    if (attachment.kind === 'video' && attachment.previewUrl) {
      return (
        <video
          src={attachment.previewUrl}
          preload="metadata"
          muted
          className={`${dim} object-cover rounded bg-black`}
        />
      )
    }
    const icon =
      attachment.kind === 'image' ? '🖼️' : attachment.kind === 'video' ? '🎬' : '📄'
    return (
      <div
        className={`${dim} flex items-center justify-center rounded bg-surface-0 border border-default text-2xl`}
      >
        {icon}
      </div>
    )
  }
  return (
    <div
      dir="ltr"
      className="inline-flex items-center gap-2 rounded-lg border border-default bg-surface-1 p-1.5 text-xs font-mono"
      title={attachment.path}
    >
      {renderPreview()}
      <div className="flex flex-col min-w-0 max-w-[140px]">
        <span className="truncate text-fg-1">{attachment.name}</span>
        <span className="truncate text-fg-3 text-[10px] inline-flex items-center gap-1">
          <span>{attachment.kind}</span>
          {visionEnabled && attachment.kind === 'image' && (
            <span
              dir="ltr"
              className="rounded-full bg-purple-100 text-purple-700 px-1.5 py-0.5 text-[9px] leading-none"
              title="Will be sent as a base64 vision content block (Settings → Claude Coverage)"
            >
              vision
            </span>
          )}
        </span>
      </div>
      {onRemove && (
        <button
          onClick={onRemove}
          className="text-fg-3 hover:text-red-600 px-1 leading-none"
          aria-label={i18n.t('chat:bubble.attachmentRemoveAria')}
        >
          ×
        </button>
      )}
    </div>
  )
}

function UserBubble({
  message,
  onPendingAction,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  // Callback for the per-bubble queue actions. Only rendered when this is a
  // pending user message AND a handler is provided (i.e., the App has wired
  // up queue management). 'fire' jumps to front and starts immediately;
  // 'cancel' drops the queued message without sending.
  onPendingAction?: (action: 'fire' | 'cancel') => void
  // In-session find - engine matches scoped to THIS message, and the
  // single active match across the session (null when the active match
  // is in a different bubble). Both optional so callers that don't care
  // about search don't have to plumb undefined through.
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  const { t: tr } = useTranslation('chat')
  // Per-line direction and alignment (memory: feedback_rtl_per_line). The
  // bubble container uses dir="auto" so the *layout* is direction-aware,
  // but each line below computes its own dir + textAlign from its own
  // content so a Hebrew message containing an English code block keeps
  // the code block LTR and left-aligned.
  const lines = message.text.split('\n')
  const pending = message.pending === true
  // Pre-filter highlights to the 'user' field. attachment.name matches are
  // rendered separately on the AttachmentChip via title prop (not visible
  // text), so we don't try to render <mark> there in v1.
  const textMatches = matchesForField(findHighlights, 'user')
  const userActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'user'
      ? findActiveMatch.localIndex
      : null
  return (
    <div dir="auto" className="flex justify-start">
      <div
        dir="auto"
        // PR-2: `glyph-chat-bubble` reads font-size + line-height from
        // the user's typography settings via CSS vars. Replaces the old
        // hard-coded `text-[15px] leading-relaxed` so size/line-height
        // are now user-customizable end-to-end.
        className={`glyph-chat-bubble max-w-2xl rounded-2xl px-4 py-3 text-white relative ${
          pending ? 'bg-blue-400 opacity-70' : 'bg-blue-600'
        }`}
      >
        {pending && (
          <div
            dir="rtl"
            className="text-[11px] font-semibold mb-1 opacity-90 flex items-center gap-1.5"
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-surface-0/80 animate-pulse shrink-0" />
            <span>{tr('bubble.queued')}</span>
            {onPendingAction && (
              <span className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onPendingAction('fire')}
                  className="text-[10px] uppercase tracking-wide font-semibold bg-surface-0/20 hover:bg-surface-0/30 rounded px-2 py-0.5"
                  title={tr('bubble.sendNowTitle')}
                >
                  {tr('bubble.sendNow')}
                </button>
                <button
                  type="button"
                  onClick={() => onPendingAction('cancel')}
                  className="text-[12px] leading-none hover:bg-surface-0/20 rounded px-1.5 py-0.5"
                  title={tr('bubble.removeFromQueue')}
                  aria-label={tr('bubble.removeFromQueue')}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        )}
        {message.attachments && message.attachments.length > 0 && (
          <div dir="ltr" className="flex flex-wrap gap-2 mb-2">
            {message.attachments.map((a) => (
              <AttachmentChip key={a.uid} attachment={a} size="sm" />
            ))}
          </div>
        )}
        {message.text &&
          (() => {
            // Render line-by-line. For each line, compute its byte offset
            // in the full message.text so HighlightedText can map engine
            // match indices (which are field-relative) to per-line slices.
            let offset = 0
            return lines.map((line, i) => {
              const lineOffset = offset
              offset += line.length + 1 // +1 for the consumed \n
              const lineDir = detectDir(line)
              return (
                <div
                  key={i}
                  dir={lineDir}
                  className="whitespace-pre-wrap"
                  style={{ textAlign: lineDir === 'rtl' ? 'right' : 'left' }}
                >
                  {line ? (
                    <HighlightedText
                      text={line}
                      matches={textMatches}
                      activeLocalIndex={userActiveLocalIndex}
                      messageId={message.id}
                      field="user"
                      lineOffset={lineOffset}
                    />
                  ) : (
                    ' '
                  )}
                </div>
              )
            })
          })()}
      </div>
    </div>
  )
}

function AssistantBubble({
  message,
  findRegex,
  findOpts,
  findActiveMatch,
}: {
  message: ChatMessage
  // Compiled search regex + opts drive the in-bubble rehype plugin that
  // walks the rendered hast and wraps matches in <mark>. The plugin
  // re-scans text nodes during render (the engine scans message.text
  // for the bar counter; the two agree for plain-text searches that
  // don't cross markdown elements).
  findRegex?: RegExp | null
  findOpts?: FindOpts
  findActiveMatch?: FindMatch | null
}) {
  // Per-line direction is handled by the markdown component handlers
  // below (p, li, blockquote each call detectDir on their own content),
  // so the bubble itself stays `dir="auto"` and gets no global textAlign
  // override (memory: feedback_rtl_per_line).
  // Active local index for THIS message+field, else null. The rehype
  // plugin gives the matching <mark> a louder visual treatment.
  const assistantActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'assistant'
      ? findActiveMatch.localIndex
      : null
  // Plugin is conditional - when there's no query we skip the rehype
  // pass entirely so plain markdown rendering stays on the fast path.
  const rehypePlugins =
    findRegex && findOpts
      ? [
          rehypeHighlightMatches({
            regex: findRegex,
            opts: findOpts,
            messageId: message.id,
            field: 'assistant',
            activeLocalIndex: assistantActiveLocalIndex,
          }),
        ]
      : undefined
  return (
    <div dir="auto" className="flex justify-end">
      <div
        dir="auto"
        // aria-live: streamed assistant responses arrive in deltas; polite
        // announcement lets screen readers narrate new content without
        // interrupting the current speech buffer (rule 16, IS 5568).
        aria-live="polite"
        aria-atomic="false"
        role="article"
        className="glyph-chat-bubble max-w-2xl rounded-2xl px-4 py-3 bg-surface-0 text-fg-1 border border-default shadow-sm"
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={rehypePlugins}
          components={{
            pre: ({ children }) => (
              <pre
                dir="ltr"
                className="my-2 overflow-x-auto rounded-lg bg-surface-2 p-3 text-[13px] font-mono leading-relaxed text-fg-1"
                style={{ textAlign: 'left' }}
              >
                {children}
              </pre>
            ),
            code: ({ className, children }) => {
              const isFenced = className?.startsWith('language-') ?? false
              if (isFenced) {
                return (
                  <code className={className} dir="ltr">
                    {children}
                  </code>
                )
              }
              return (
                <code
                  dir="ltr"
                  className="rounded bg-surface-2 px-1 py-0.5 text-[13px] font-mono text-fg-1"
                >
                  {children}
                </code>
              )
            },
            p: ({ children }) => {
              const t = extractText(children)
              const pDir = detectDir(t)
              return (
                <p
                  dir={pDir}
                  className="my-2 first:mt-0 last:mb-0"
                  style={{ textAlign: pDir === 'rtl' ? 'right' : 'left' }}
                >
                  {children}
                </p>
              )
            },
            ul: ({ children }) => (
              <ul className="my-2 list-disc ms-5 space-y-1">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="my-2 list-decimal ms-5 space-y-1">{children}</ol>
            ),
            li: ({ children }) => {
              const t = extractText(children)
              const liDir = detectDir(t)
              return (
                <li
                  dir={liDir}
                  style={{ textAlign: liDir === 'rtl' ? 'right' : 'left' }}
                >
                  {children}
                </li>
              )
            },
            h1: ({ children }) => (
              <h1 className="text-xl font-semibold my-3 first:mt-0">{children}</h1>
            ),
            h2: ({ children }) => (
              <h2 className="text-lg font-semibold my-3 first:mt-0">{children}</h2>
            ),
            h3: ({ children }) => (
              <h3 className="text-base font-semibold my-2 first:mt-0">{children}</h3>
            ),
            a: ({ href, children }) => (
              <a
                href={href}
                onClick={(e) => {
                  e.preventDefault()
                  void openExternal(href, 'markdown')
                }}
                dir="ltr"
                className="text-blue-600 underline hover:text-blue-800 cursor-pointer"
              >
                {children}
              </a>
            ),
            strong: ({ children }) => (
              <strong className="font-semibold">{children}</strong>
            ),
            em: ({ children }) => <em className="italic">{children}</em>,
            blockquote: ({ children }) => {
              const t = extractText(children)
              const bqDir = detectDir(t)
              return (
                <blockquote
                  dir={bqDir}
                  className="my-2 border-s-4 border-strong ps-3 text-fg-1"
                  style={{ textAlign: bqDir === 'rtl' ? 'right' : 'left' }}
                >
                  {children}
                </blockquote>
              )
            },
            // Explicit override for the <mark> elements the in-session find
            // rehype plugin injects. The default react-markdown renderer
            // would also work, but listing it here guarantees data-* attrs
            // and the custom class survive verbatim and gives the find
            // bar's querySelector something stable to target.
            mark: ({ children, ...props }) => <mark {...props}>{children}</mark>,
            hr: () => <hr className="my-3 border-default" />,
            table: ({ children }) => (
              <div className="my-2 overflow-x-auto">
                <table className="text-sm border-collapse" dir="ltr">
                  {children}
                </table>
              </div>
            ),
            th: ({ children }) => (
              <th className="border border-strong px-2 py-1 bg-surface-1 font-semibold text-left">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="border border-strong px-2 py-1">{children}</td>
            ),
          }}
        >
          {message.text}
        </ReactMarkdown>
        {message.cost !== undefined && (
          <div
            dir="ltr"
            // text-end = logical end of the bubble's resolved direction, so
            // the price aligns to the trailing edge regardless of the
            // bubble's auto-detected dir.
            className="mt-2 text-[11px] font-mono opacity-50 text-end"
          >
            ${message.cost.toFixed(4)}
          </div>
        )}
      </div>
    </div>
  )
}

function ThinkingBubble({
  message,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  const { t: tr } = useTranslation('chat')
  const isRedacted = message.text === '__REDACTED__'
  const [open, setOpen] = useState(false)
  const preview = isRedacted
    ? tr('thinking.redactedPreview')
    : message.text.slice(0, 80).replace(/\s+/g, ' ').trim()
  // Per-line dir (memory: feedback_rtl_per_line). Preview is a single
  // collapsed line so detectDir on the preview itself is correct; the
  // expanded body uses dir="auto" + per-line iteration below.
  const previewDir = detectDir(preview)

  const textMatches = matchesForField(findHighlights, 'thinking')
  const thinkingActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'thinking'
      ? findActiveMatch.localIndex
      : null
  // Auto-expand the bubble when ITS active match is set - otherwise the
  // user advances to a match that lives inside a collapsed thinking
  // bubble and sees nothing. Keep the manual open state intact so the
  // user can still collapse it themselves once they're done reading.
  useEffect(() => {
    if (thinkingActiveLocalIndex !== null && !open) {
      console.info('[glyph find] thinking auto-expand for active match', {
        messageId: message.id,
        localIndex: thinkingActiveLocalIndex,
      })
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: auto-expands a collapsed thinking bubble when the global find cursor lands inside it; guarded above by !open so it never re-fires after expanding.
      setOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thinkingActiveLocalIndex])

  return (
    <div dir="rtl" className="flex justify-end">
      <details
        open={open}
        onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
        className="max-w-2xl w-full rounded-2xl border border-dashed border-strong bg-surface-1 text-fg-2"
      >
        <summary
          dir="rtl"
          className="cursor-pointer select-none px-4 py-2 text-xs flex items-center gap-2 hover:bg-surface-2 rounded-2xl"
        >
          <span className="text-fg-3">💭</span>
          <span className="font-semibold">{isRedacted ? tr('thinking.labelRedacted') : tr('thinking.label')}</span>
          {/* Match-count badge when this collapsed bubble contains search hits.
              Auto-expand above handles the active-match case; this is for
              non-active matches the user can see at a glance and click to
              expand manually. */}
          {!open && textMatches.length > 0 && (
            <span
              className="inline-flex items-center bg-yellow-200 text-yellow-900 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
              title={tr('thinking.matchesTitle', { count: textMatches.length })}
              dir="ltr"
            >
              +{textMatches.length}
            </span>
          )}
          {!open && (
            <span
              dir={previewDir}
              className="truncate flex-1 text-fg-2"
              style={{ textAlign: previewDir === 'rtl' ? 'right' : 'left' }}
            >
              {preview}
              {!isRedacted && message.text.length > 80 ? '…' : ''}
            </span>
          )}
          <span className="text-fg-3 text-[10px]">{open ? '▼' : '◀'}</span>
        </summary>
        <div
          dir="rtl"
          className="px-4 py-3 text-[13px] leading-relaxed border-t border-dashed border-strong"
        >
          {isRedacted ? (
            <div className="text-fg-2 space-y-3">
              <p
                dir={detectDir(tr('thinking.redactedPlain'))}
                style={{
                  textAlign:
                    detectDir(tr('thinking.redactedPlain')) === 'rtl' ? 'right' : 'left',
                }}
              >
                {tr('thinking.redactedPlain')}
              </p>
              <details
                className="text-fg-3 text-[12px]"
                onToggle={(e) => {
                  if ((e.target as HTMLDetailsElement).open) {
                    console.info('[glyph thinking-card] why opened', {
                      messageId: message.id,
                    })
                  }
                }}
              >
                <summary className="cursor-pointer select-none hover:text-fg-2 inline-block">
                  {tr('thinking.redactedWhyToggle')}
                </summary>
                <div className="mt-2 space-y-1">
                  <p
                    dir={detectDir(tr('thinking.redactedBody1Prefix'))}
                    style={{
                      textAlign:
                        detectDir(tr('thinking.redactedBody1Prefix')) === 'rtl'
                          ? 'right'
                          : 'left',
                    }}
                  >
                    {tr('thinking.redactedBody1Prefix')}{' '}
                    <code dir="ltr" className="font-mono">
                      --output-format stream-json
                    </code>{' '}
                    {tr('thinking.redactedBody1Suffix')}
                  </p>
                  <p
                    dir={detectDir(tr('thinking.redactedBody2'))}
                    style={{
                      textAlign:
                        detectDir(tr('thinking.redactedBody2')) === 'rtl'
                          ? 'right'
                          : 'left',
                    }}
                  >
                    {tr('thinking.redactedBody2')}
                  </p>
                </div>
              </details>
            </div>
          ) : (
            // Per-line dir + alignment so a Hebrew thinking trace
            // containing an English code reference renders correctly on
            // both halves (memory: feedback_rtl_per_line).
            <div dir="auto" className="italic whitespace-pre-wrap">
              {(() => {
                const lines = message.text.split('\n')
                let offset = 0
                return lines.map((line, i) => {
                  const lineOffset = offset
                  offset += line.length + 1
                  const lineDir = detectDir(line)
                  return (
                    <div
                      key={i}
                      dir={lineDir}
                      style={{ textAlign: lineDir === 'rtl' ? 'right' : 'left' }}
                    >
                      {line ? (
                        <HighlightedText
                          text={line}
                          matches={textMatches}
                          activeLocalIndex={thinkingActiveLocalIndex}
                          messageId={message.id}
                          field="thinking"
                          lineOffset={lineOffset}
                        />
                      ) : (
                        ' '
                      )}
                    </div>
                  )
                })
              })()}
            </div>
          )}
        </div>
      </details>
    </div>
  )
}

// Compact inline indicator for a tool call. While running it shows a spinner;
// after the result arrives it flips to ✓ or ✗ depending on success.
// Phase 1 (harness coverage v0.1): AskUserQuestion is the first harness tool
// that pauses claude until the host responds. The schema is documented in
// _plans/2026-05-20-stream-json-observed-contract.md. The card renders an
// inline question form (radio for single-select, checkbox for multi-select,
// "Other" free-text per spec), accepts the user's choices, formats the
// natural-language summary string claude expects, and posts it back via
// send_tool_result. After submit the card stays mounted in read-only mode
// so the user can see what they answered.
type AskUserQuestionInput = {
  questions: Array<{
    question: string
    header: string
    multiSelect?: boolean
    options: Array<{ label: string; description?: string }>
  }>
}

// Watchdog: phrases the model emits when it (wrongly) decides AskUserQuestion
// has failed. The root cause is in the permission-bridge flow — answers come
// back as `behavior:"deny" + message:"User has answered..."`, which claude
// then forwards to the model as a tool_result flagged `is_error=true`. Some
// turns the model reads the message correctly, some turns it reads the flag
// and narrates a fallback. The system-prompt nudge in start_session (see
// src-tauri/src/lib.rs) bans the wording; this regex catches anything that
// slips through so we can auto-fire a single corrective turn. Phrases drawn
// from observed misnarrations (Yoav, 2026-05-20) — extend as new variants
// surface.
const ASKUSER_WATCHDOG_RE =
  /(?:tool (?:errored|failed|broke|is broken|isn['’]t responding|is not responding|is unavailable|appears stuck|stopped responding)|tool is timing out|tool isn['’]t responding|the question tool|errored out|timed out|timing out|lay (?:it|out|this|the proposal|the choices|the options|the plan|the key choices)\s*(?:out\s*)?inline|inline so you can (?:answer|steer)|proceed by drafting|proceed with (?:sensible )?defaults|with sensible defaults|fall(?:ing)? back to inline)/i

// Phase 2 polish (harness coverage v0.1): the Task* family (TaskCreate /
// TaskUpdate / TaskGet / TaskList / TaskOutput / TaskStop) is what claude
// reaches for instead of TodoWrite in opus-4.7 — sequential checklists
// consequently spam the chat with one ✓-pill per call. We aggregate every
// Task* event in a session into a single synthetic bubble whose name is
// __GlyphTasksPanel__; each Task* tool_use appends a row, and each
// matching tool_result flips just that row's status. The synthetic name
// is private to Glyph (claude can't emit it). See Yoav's 2026-05-20 ask:
// "many TaskCreate created but it's unclear what they mean."
const TASK_FAMILY_TOOLS = new Set([
  'TaskCreate',
  'TaskUpdate',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'TaskStop',
])
const TASKS_PANEL_TOOL_NAME = '__GlyphTasksPanel__'

type TasksPanelRow = {
  id: string
  toolUseId: string
  toolName: string
  summary: string
  status: 'running' | 'done' | 'error'
  timestamp: number
}
type TasksPanelInput = { rows: TasksPanelRow[] }

// Pre-computed display summary for a Task* tool call. Reused by the
// aggregator AND the per-pill fallback so they stay in sync.
function summarizeTaskCall(
  toolName: string,
  input: Record<string, unknown>
): string {
  const i = input || {}
  if (toolName === 'TaskCreate') {
    const desc = typeof i.description === 'string' ? i.description.trim() : ''
    const sub = typeof i.subagent_type === 'string' ? i.subagent_type : ''
    if (desc && sub) return `${sub} · ${desc}`
    return desc || sub || ''
  }
  if (toolName === 'TaskUpdate') {
    const tid = typeof i.task_id === 'string' ? i.task_id.slice(0, 8) : ''
    const st = typeof i.status === 'string' ? i.status : ''
    if (tid && st) return `${tid} → ${st}`
    return st || tid || ''
  }
  if (toolName === 'TaskList') return 'list active tasks'
  if (typeof i.task_id === 'string') return i.task_id.slice(0, 8)
  return ''
}

// Phase 2a (harness coverage v0.1): TodoWrite is the model's internal task
// list. Per the wire contract captured in Phase 0, each todo carries an
// imperative `content` (shown when pending/completed) and a present-
// continuous `activeForm` (shown while in_progress). The tool_result is
// fixed boilerplate handled by the CLI; this component is display-only.
type TodoWriteInput = {
  todos: Array<{
    content: string
    activeForm: string
    status: 'pending' | 'in_progress' | 'completed'
  }>
}

// Phase 5b (harness coverage v0.1): Stuck-Session fallback for any harness
// tool that hits the MCP permission bridge without a dedicated React card.
// Without this, claude would block forever on an unanswerable permission
// request. Allow-once / Skip / Cancel + trust-contract sentence keep the
// session unwedgeable.
function StuckSessionCard({
  permissionRequestId,
  toolName,
  input,
  status,
}: {
  permissionRequestId?: string
  toolName: string
  input: Record<string, unknown>
  status: 'running' | 'done' | 'error'
}) {
  const [submitting, setSubmitting] = useState<
    'allow' | 'skip' | 'cancel' | null
  >(null)
  const [submittedChoice, setSubmittedChoice] = useState<
    'allow' | 'skip' | 'cancel' | null
  >(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [showDetails, setShowDetails] = useState(false)
  const frozen =
    submittedChoice !== null || status === 'done' || status === 'error'

  async function choose(choice: 'allow' | 'skip' | 'cancel') {
    if (!permissionRequestId || frozen || submitting !== null) return
    setSubmitting(choice)
    setSubmitError(null)
    console.info('[recovery action] StuckSession choice', {
      permissionRequestId,
      toolName,
      choice,
    })
    try {
      if (choice === 'allow') {
        await invoke('glyph_respond_permission', {
          requestId: permissionRequestId,
          behavior: 'allow',
          updatedInput: input,
        })
      } else if (choice === 'skip') {
        await invoke('glyph_respond_permission', {
          requestId: permissionRequestId,
          behavior: 'deny',
          message: `The user chose to skip the "${toolName}" tool call for this turn. Continue without it — propose an alternative path or ask the user how to proceed.`,
        })
      } else {
        await invoke('glyph_respond_permission', {
          requestId: permissionRequestId,
          behavior: 'deny',
          message: `The user aborted the "${toolName}" tool call. Stop the current line of work and wait for the user's next instruction.`,
        })
      }
      setSubmittedChoice(choice)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[recovery action] failed', msg)
      setSubmitError(msg)
    } finally {
      setSubmitting(null)
    }
  }

  const inputPreview = (() => {
    try {
      return JSON.stringify(input, null, 2)
    } catch {
      return String(input)
    }
  })()

  return (
    <div
      dir="rtl"
      className="rounded-2xl border border-slate-300 bg-slate-50/70 px-5 py-4 shadow-sm max-w-3xl mx-auto w-full"
      data-testid="stuck-session-card"
    >
      <div className="flex items-center gap-2 mb-2">
        <span className={status === 'running' && !frozen ? 'animate-pulse' : ''}>
          {frozen ? '✓' : '⚑'}
        </span>
        <span className="text-sm font-semibold text-slate-900" dir="auto">
          {frozen
            ? `נשלח · ${submittedChoice}`
            : `Claude מבקש פעולה שגלִיף עוד לא תומך בה: ${toolName}`}
        </span>
      </div>
      <p className="text-[12.5px] text-fg-2 leading-relaxed mb-3" dir="auto">
        גלִיף מתעדכן עם Claude — חלק מהפיצ׳רים החדשים עוד בפיתוח. בחר כיצד להתקדם:
      </p>

      <div className="mb-3">
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          className="text-[12px] text-slate-700 hover:text-slate-900 underline-offset-2 hover:underline"
        >
          {showDetails ? 'הסתר פרטים טכניים' : 'הצג פרטים טכניים'}
        </button>
        {showDetails && (
          <pre
            dir="ltr"
            className="mt-2 max-h-[200px] overflow-auto rounded-md bg-white border border-bg-3 p-2 text-[11px] leading-snug font-mono text-fg-1 whitespace-pre-wrap"
          >
            {inputPreview}
          </pre>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          disabled={frozen || submitting !== null}
          onClick={() => choose('allow')}
          className={`px-3 py-2 rounded-lg text-[13px] font-medium transition ${
            submittedChoice === 'allow'
              ? 'bg-emerald-600 text-white ring-2 ring-emerald-300/60'
              : frozen
              ? 'bg-bg-2 text-fg-3 cursor-not-allowed'
              : 'bg-white text-fg-1 border border-bg-3 hover:bg-emerald-50 hover:border-emerald-300'
          }`}
        >
          אישור חד-פעמי
          <div
            className={`text-[10.5px] mt-0.5 ${
              submittedChoice === 'allow' ? 'text-white/80' : 'text-fg-2'
            }`}
          >
            Run as-is
          </div>
        </button>
        <button
          type="button"
          disabled={frozen || submitting !== null}
          onClick={() => choose('skip')}
          className={`px-3 py-2 rounded-lg text-[13px] font-medium transition ${
            submittedChoice === 'skip'
              ? 'bg-amber-600 text-white ring-2 ring-amber-300/60'
              : frozen
              ? 'bg-bg-2 text-fg-3 cursor-not-allowed'
              : 'bg-white text-fg-1 border border-bg-3 hover:bg-amber-50 hover:border-amber-300'
          }`}
        >
          דלג הפעם
          <div
            className={`text-[10.5px] mt-0.5 ${
              submittedChoice === 'skip' ? 'text-white/80' : 'text-fg-2'
            }`}
          >
            Continue without it
          </div>
        </button>
        <button
          type="button"
          disabled={frozen || submitting !== null}
          onClick={() => choose('cancel')}
          className={`px-3 py-2 rounded-lg text-[13px] font-medium transition ${
            submittedChoice === 'cancel'
              ? 'bg-red-600 text-white ring-2 ring-red-300/60'
              : frozen
              ? 'bg-bg-2 text-fg-3 cursor-not-allowed'
              : 'bg-white text-fg-1 border border-bg-3 hover:bg-red-50 hover:border-red-300'
          }`}
        >
          בטל
          <div
            className={`text-[10.5px] mt-0.5 ${
              submittedChoice === 'cancel' ? 'text-white/80' : 'text-fg-2'
            }`}
          >
            Stop here
          </div>
        </button>
      </div>

      {submitError && (
        <div
          className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700"
          dir="auto"
        >
          שגיאה: {submitError}
        </div>
      )}
    </div>
  )
}

function TasksPanelCard({ input }: { input: TasksPanelInput }) {
  const rows = Array.isArray(input?.rows) ? input.rows : []
  const completed = rows.filter((r) => r.status === 'done').length
  const errored = rows.filter((r) => r.status === 'error').length
  const running = rows.filter((r) => r.status === 'running').length
  return (
    <div
      dir="rtl"
      className="rounded-2xl border border-bg-3 bg-bg-1 px-5 py-4 shadow-sm max-w-3xl mx-auto w-full"
      data-testid="tasks-panel-card"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-base">🧵</span>
          <span className="text-sm font-semibold text-fg-1">Subagent Tasks</span>
          <span className="text-[12px] text-fg-2 font-mono">
            {completed}/{rows.length}
            {errored > 0 && (
              <span className="text-red-600"> · {errored} שגיאות</span>
            )}
          </span>
        </div>
        {running > 0 && (
          <span className="text-[12px] text-amber-700 animate-pulse">
            ▸ {running} בריצה
          </span>
        )}
      </div>
      <ul className="space-y-1.5">
        {rows.map((r) => {
          const icon =
            r.status === 'done' ? '✓' : r.status === 'error' ? '✗' : '◐'
          const iconColor =
            r.status === 'done'
              ? 'text-emerald-600'
              : r.status === 'error'
              ? 'text-red-600'
              : 'text-amber-600'
          return (
            <li key={r.id} className="flex items-start gap-2.5">
              <span
                className={`mt-[2px] inline-block w-4 text-center font-mono ${iconColor} ${
                  r.status === 'running' ? 'animate-pulse' : ''
                }`}
              >
                {icon}
              </span>
              <span
                className="inline-block rounded-full bg-bg-2 text-fg-2 text-[10px] font-mono px-1.5 py-0.5 shrink-0 mt-[2px]"
                dir="ltr"
              >
                {r.toolName.replace(/^Task/, '')}
              </span>
              <span className="text-[13.5px] text-fg-1 min-w-0 flex-1" dir="auto">
                {r.summary || <span className="text-fg-3 italic">(no detail)</span>}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function TodoWriteCard({ input }: { input: TodoWriteInput }) {
  const todos = Array.isArray(input?.todos) ? input.todos : []
  const completed = todos.filter((t) => t.status === 'completed').length
  const inProgress = todos.find((t) => t.status === 'in_progress')
  return (
    <div
      dir="rtl"
      className="rounded-2xl border border-bg-3 bg-bg-1 px-5 py-4 shadow-sm max-w-3xl mx-auto w-full"
      data-testid="todo-write-card"
    >
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-base">📋</span>
          <span className="text-sm font-semibold text-fg-1">
            TodoWrite
          </span>
          <span className="text-[12px] text-fg-2 font-mono">
            {completed}/{todos.length}
          </span>
        </div>
        {inProgress && (
          <span
            className="text-[12px] text-amber-700 truncate max-w-[60%]"
            dir="auto"
          >
            ▸ {inProgress.activeForm}
          </span>
        )}
      </div>
      <ul className="space-y-1.5">
        {todos.map((todo, i) => {
          const icon =
            todo.status === 'completed'
              ? '✓'
              : todo.status === 'in_progress'
              ? '◐'
              : '○'
          const iconColor =
            todo.status === 'completed'
              ? 'text-emerald-600'
              : todo.status === 'in_progress'
              ? 'text-amber-600'
              : 'text-fg-3'
          const textClass =
            todo.status === 'completed'
              ? 'line-through text-fg-3'
              : todo.status === 'in_progress'
              ? 'text-fg-1 font-medium'
              : 'text-fg-2'
          const label =
            todo.status === 'in_progress' ? todo.activeForm : todo.content
          return (
            <li key={i} className="flex items-start gap-2.5">
              <span
                className={`mt-[2px] inline-block w-4 text-center font-mono ${iconColor} ${
                  todo.status === 'in_progress' ? 'animate-pulse' : ''
                }`}
              >
                {icon}
              </span>
              <span className={`text-[14px] ${textClass}`} dir="auto">
                {label}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// Phase 2b (harness coverage v0.1): ExitPlanMode is claude's way of saying
// "I'm done planning, please review and tell me how to proceed." The wire
// input is just `{plan: "<markdown>"}`; the user's response shapes how
// execution continues (acceptEdits / default / auto / keep planning /
// ultraplan). We send the choice back as deny+message — the message text
// is parsed by the model as natural-language guidance, same pattern as
// AskUserQuestion.
type ExitPlanModeInput = { plan?: string }
type ExitPlanChoice =
  | 'AcceptEdits'
  | 'Default'
  | 'Auto'
  | 'KeepPlanning'
  | 'Ultraplan'
  | 'Other'

function ExitPlanModeCard({
  permissionRequestId,
  input,
  status,
}: {
  permissionRequestId?: string
  input: ExitPlanModeInput
  status: 'running' | 'done' | 'error'
}) {
  const { t: tr } = useTranslation('modals')
  const plan = typeof input?.plan === 'string' ? input.plan : ''
  // Two-phase UX (matches AskUserQuestionCard): the user picks a choice
  // first (selectedChoice), reviews it, then explicitly hits Send. Only on
  // Send do we fire the MCP response. submittedChoice is the post-send
  // freeze; selectedChoice is the pre-send pick.
  const [selectedChoice, setSelectedChoice] = useState<ExitPlanChoice | null>(null)
  const [otherText, setOtherText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submittedChoice, setSubmittedChoice] = useState<ExitPlanChoice | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const frozen =
    submittedChoice !== null || status === 'done' || status === 'error'

  function messageFor(choice: ExitPlanChoice): string {
    switch (choice) {
      case 'AcceptEdits':
        return 'The user approved the plan. Exit plan mode and proceed with execution; the user has granted acceptEdits — auto-accept file edits as you work.'
      case 'Default':
        return 'The user approved the plan. Exit plan mode and proceed with execution under the default permission mode (ask before destructive actions).'
      case 'Auto':
        return 'The user approved the plan and asked you to proceed in auto mode — work autonomously through the steps without re-confirming each one.'
      case 'KeepPlanning':
        return "The user wants to keep planning. Stay in plan mode, refine or deepen the plan based on the user's next message; do not start executing yet."
      case 'Ultraplan':
        return 'The user wants to invoke Ultraplan to deepen the plan further. Stay in plan mode and apply an Ultraplan pass — explore alternatives, surface tradeoffs, and tighten the chosen approach before exiting.'
      case 'Other':
        return `The user reviewed the plan and left this instruction instead of one of the standard choices: "${otherText.trim()}". Interpret it carefully and act on it — it may be an approval with conditions, a request to revise specific parts of the plan, or a change of direction.`
    }
  }

  async function submit() {
    if (!selectedChoice || !permissionRequestId || frozen || submitting) return
    // Other requires the user to actually type something — empty Other is a
    // no-op (we'd send the model an empty string as its "instruction").
    if (selectedChoice === 'Other' && !otherText.trim()) return
    setSubmitting(true)
    setSubmitError(null)
    const message = messageFor(selectedChoice)
    console.info('[harness tool respond] ExitPlanMode submit', {
      permissionRequestId,
      choice: selectedChoice,
      length: message.length,
    })
    try {
      await invoke('glyph_respond_permission', {
        requestId: permissionRequestId,
        behavior: 'deny',
        message,
      })
      setSubmittedChoice(selectedChoice)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[harness tool respond] ExitPlanMode failed', msg)
      setSubmitError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  // Each button has a short label and a one-line explainer beneath. Order
  // matches the in-terminal Claude Code TUI so muscle memory carries over.
  const buttons: Array<{
    choice: ExitPlanChoice
    label: string
    sub: string
    primary?: boolean
  }> = [
    {
      choice: 'AcceptEdits',
      label: tr('exitPlanMode.choiceAcceptEditsLabel'),
      sub: tr('exitPlanMode.choiceAcceptEditsSub'),
      primary: true,
    },
    {
      choice: 'Default',
      label: tr('exitPlanMode.choiceDefaultLabel'),
      sub: tr('exitPlanMode.choiceDefaultSub'),
    },
    {
      choice: 'Auto',
      label: tr('exitPlanMode.choiceAutoLabel'),
      sub: tr('exitPlanMode.choiceAutoSub'),
    },
    {
      choice: 'KeepPlanning',
      label: tr('exitPlanMode.choiceKeepPlanningLabel'),
      sub: tr('exitPlanMode.choiceKeepPlanningSub'),
    },
    {
      choice: 'Ultraplan',
      label: tr('exitPlanMode.choiceUltraplanLabel'),
      sub: tr('exitPlanMode.choiceUltraplanSub'),
    },
    {
      choice: 'Other',
      label: tr('exitPlanMode.choiceOtherLabel'),
      sub: tr('exitPlanMode.choiceOtherSub'),
    },
  ]

  return (
    <div
      dir="auto"
      className="rounded-2xl border border-indigo-200 bg-indigo-50/40 px-5 py-4 shadow-sm max-w-4xl mx-auto w-full"
      data-testid="exit-plan-mode-card"
    >
      <div className="flex items-center gap-2 mb-3">
        <span className={status === 'running' && !frozen ? 'animate-pulse' : ''}>
          {frozen ? '✓' : '🧭'}
        </span>
        <span className="text-sm font-semibold text-indigo-900">
          {frozen
            ? tr('exitPlanMode.headerSent', { choice: submittedChoice ?? '' })
            : tr('exitPlanMode.headerAsking')}
        </span>
      </div>

      {/* Plan body. We render as preformatted text so structure (lists,
          code blocks, indentation) survives. A proper markdown render with
          react-markdown is a v0.2 polish — for v0.1 the model's own
          formatting is good enough. */}
      <div
        className="rounded-lg bg-white/80 border border-bg-3 p-3 mb-4 max-h-[420px] overflow-auto"
        dir="auto"
      >
        <pre className="whitespace-pre-wrap text-[13.5px] leading-[1.55] text-fg-1 font-sans m-0">
          {plan || tr('exitPlanMode.noPlan')}
        </pre>
      </div>

      {/* Choice grid. Buttons SELECT a choice (radio-like); they do NOT
          submit. Selected button is visually highlighted; user must hit Send
          below to actually transmit. This matches AskUserQuestionCard's
          select-then-send pattern and prevents accidental commit on a
          mis-click. The frozen state shows the chosen one highlighted. */}
      <div className="grid gap-2">
        {buttons.map((b) => {
          const isSelected = selectedChoice === b.choice && !frozen
          const isSubmitted = submittedChoice === b.choice
          const highlighted = isSelected || isSubmitted
          const baseClass = b.primary
            ? 'col-span-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition'
            : 'px-3 py-2 rounded-lg text-[13px] font-medium transition'
          const stateClass = highlighted
            ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-300/60'
            : frozen
            ? 'bg-bg-2 text-fg-3 cursor-not-allowed'
            : 'bg-white text-fg-1 border border-bg-3 hover:bg-bg-1 hover:border-indigo-300'
          return (
            <button
              key={b.choice}
              type="button"
              disabled={frozen || submitting}
              onClick={() => setSelectedChoice(b.choice)}
              className={`${baseClass} ${stateClass} text-start ${
                frozen ? 'cursor-default' : 'cursor-pointer'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div dir="auto">{b.label}</div>
                  <div
                    className={`text-[11.5px] mt-0.5 ${
                      highlighted ? 'text-white/80' : 'text-fg-2'
                    }`}
                    dir="auto"
                  >
                    {b.sub}
                  </div>
                </div>
                {highlighted && <span className="text-base shrink-0">✓</span>}
              </div>
            </button>
          )
        })}
      </div>

      {/* Other free-text input: only shown when the user picks the Other
          button. Disabled when frozen so the user can still see what they
          typed after submission. */}
      {selectedChoice === 'Other' && (
        <div className="mt-3">
          <textarea
            autoFocus
            disabled={frozen || submitting}
            value={otherText}
            onChange={(e) => setOtherText(e.target.value)}
            placeholder={tr('exitPlanMode.customPlaceholder')}
            dir="auto"
            rows={3}
            className="w-full rounded-lg border border-bg-3 bg-white px-3 py-2 text-sm text-fg-1 focus:outline-none focus:ring-2 focus:ring-indigo-300 resize-y"
          />
        </div>
      )}

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="text-[12px] text-fg-2">
          {frozen
            ? tr('exitPlanMode.statusSent')
            : selectedChoice === 'Other' && !otherText.trim()
            ? tr('exitPlanMode.statusTypeFirst')
            : selectedChoice
            ? tr('exitPlanMode.statusReadyToSend')
            : tr('exitPlanMode.statusPickFirst')}
        </div>
        <button
          type="button"
          disabled={
            !selectedChoice ||
            submitting ||
            frozen ||
            (selectedChoice === 'Other' && !otherText.trim())
          }
          onClick={submit}
          className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
            !selectedChoice ||
            submitting ||
            frozen ||
            (selectedChoice === 'Other' && !otherText.trim())
              ? 'bg-bg-3 text-fg-3 cursor-not-allowed'
              : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm'
          }`}
        >
          {submitting
            ? tr('exitPlanMode.submitting')
            : frozen
            ? tr('exitPlanMode.submitted')
            : tr('exitPlanMode.submit')}
        </button>
      </div>

      {submitError && (
        <div
          className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700"
          dir="auto"
        >
          {tr('exitPlanMode.submitError')} {submitError}
        </div>
      )}
    </div>
  )
}

// Per the AskUserQuestion tool contract (from claude's system prompt):
// "If you recommend a specific option, make that the first option in the
// list and add '(Recommended)' at the end of the label." We honor that
// hint by badging + pre-selecting the option. cleanLabel strips the suffix
// for display so the chip doesn't repeat the badge text; the canonical
// label (with the suffix) is still sent back in the tool_result so the
// model recognizes which option the user picked.
function isRecommendedLabel(label: string): boolean {
  return /\s*\(recommended\)\s*$/i.test(label.trim())
}
function cleanLabel(label: string): string {
  return label.replace(/\s*\(recommended\)\s*$/i, '').trim()
}

function AskUserQuestionCard({
  sessionUid,
  toolUseId,
  permissionRequestId,
  input,
  status,
}: {
  sessionUid: string
  toolUseId: string
  permissionRequestId?: string
  input: AskUserQuestionInput
  status: 'running' | 'done' | 'error'
}) {
  const { t: tr } = useTranslation('modals')
  const questions = Array.isArray(input?.questions) ? input.questions : []
  // Selections keyed by question text. For single-select, value is a single
  // label string; for multi-select, value is a Set of labels. "Other" lives
  // in `other` map keyed by question text — when populated and selected, it
  // overrides the label slot for that question.
  //
  // No pre-selection. The (Recommended) badge stays purely visual — the
  // model marks one option per single-select question and Glyph renders a
  // star badge, but the user must explicitly click to choose. Earlier we
  // pre-selected the recommended option for one-click confirm, which read
  // as "the system answered for me" once auto-advance + auto-submit
  // landed on top: the option already looked picked, the tab dot already
  // looked completed, and the next click felt like a re-confirm rather
  // than a first choice. Yoav called this out 2026-05-20; dropping the
  // pre-selection while keeping the badge is the fix.
  const [selections, setSelections] = useState<Record<string, string | Set<string>>>(
    {}
  )
  const [otherText, setOtherText] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  // Phase 2 polish: when there are multiple questions, render them as tabs
  // (matches the VS Code Claude extension's AskUserQuestion UI). Single-
  // question case falls back to the inline layout — tabs add clutter when
  // there's nothing to navigate between.
  const [activeTabIndex, setActiveTabIndex] = useState(0)
  // Auto-submit arming flag. Set to true when the user picks a real option
  // (not "Other") on the LAST tab, *and* the form has no multi-select
  // questions. A useEffect below watches selections and submits as soon as
  // every question is answered. Multi-select forms intentionally never
  // arm — the user always confirms those with the explicit Send button.
  const [autoSubmitArmed, setAutoSubmitArmed] = useState(false)
  const hasMultiSelectQuestion = questions.some((q) => Boolean(q.multiSelect))
  // The tool gets marked 'done' by the existing sdk:tool_result handler; the
  // card freezes when that happens so the read-only summary survives across
  // re-renders. We don't reset `submitted` on `done` — the user already
  // confirmed their choice locally.
  const frozen = submitted || status === 'done' || status === 'error'

  function pickSingle(qText: string, label: string) {
    setSelections((s) => ({ ...s, [qText]: label }))
    // Auto-advance UX (matches Visual Studio / the VS Code Claude extension):
    // picking a regular option on a single-select question advances to the
    // next tab; on the last tab it arms an auto-submit. "Other" never
    // advances — the user is about to type and needs the input to stay
    // visible. Multi-select questions don't call pickSingle at all, so the
    // toggleMulti path is exempt by construction.
    if (label === '__other__') return
    if (questions.length > 1 && activeTabIndex < questions.length - 1) {
      const next = activeTabIndex + 1
      console.info('[harness askUser advance]', {
        from: activeTabIndex,
        to: next,
        questionHeader: questions[activeTabIndex]?.header,
      })
      setActiveTabIndex(next)
      return
    }
    if (!hasMultiSelectQuestion) {
      console.info('[harness askUser arm-autosubmit]', {
        activeTabIndex,
        totalTabs: questions.length,
      })
      setAutoSubmitArmed(true)
    }
  }
  function toggleMulti(qText: string, label: string) {
    setSelections((s) => {
      const cur = s[qText]
      const set = cur instanceof Set ? new Set(cur) : new Set<string>()
      if (set.has(label)) set.delete(label)
      else set.add(label)
      return { ...s, [qText]: set }
    })
  }
  function isPicked(qText: string, label: string): boolean {
    const cur = selections[qText]
    if (cur instanceof Set) return cur.has(label)
    return cur === label
  }

  // Format the natural-language summary string per the observed wire contract.
  // For multi-select, labels are comma-joined. For "Other", the user's typed
  // text replaces the label.
  function formatSummary(): string {
    const parts: string[] = []
    for (const q of questions) {
      const cur = selections[q.question]
      let answerStr = ''
      if (cur instanceof Set) {
        answerStr = Array.from(cur).join(', ')
      } else if (typeof cur === 'string') {
        answerStr = cur
      }
      if (cur === '__other__' || (cur instanceof Set && cur.has('__other__'))) {
        const other = (otherText[q.question] || '').trim()
        if (other) {
          if (cur instanceof Set) {
            const rest = Array.from(cur).filter((x) => x !== '__other__')
            answerStr = [...rest, other].join(', ')
          } else {
            answerStr = other
          }
        }
      }
      parts.push(`"${q.question}"="${answerStr}"`)
    }
    return `User has answered your questions: ${parts.join(
      ', '
    )}. You can now continue with the user's answers in mind.`
  }

  function allAnswered(): boolean {
    return questions.every((q) => {
      const cur = selections[q.question]
      if (cur instanceof Set) {
        if (cur.size === 0) return false
        if (cur.has('__other__') && !(otherText[q.question] || '').trim()) return false
        return true
      }
      if (cur === '__other__') return Boolean((otherText[q.question] || '').trim())
      return Boolean(cur)
    })
  }

  // Auto-submit effect: fires once `autoSubmitArmed` is true and every
  // question has a valid answer. The arming is gated by pickSingle so this
  // only ever runs after a user-driven pick on the last tab; the answered
  // check guards against partial state (e.g., an Other field still empty).
  useEffect(() => {
    if (!autoSubmitArmed) return
    if (frozen || submitting) return
    if (hasMultiSelectQuestion) return
    if (!allAnswered()) return
    console.info('[harness askUser auto-submit fire]', {
      totalTabs: questions.length,
    })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: auto-submit guard is gated by autoSubmitArmed above, so this only fires once per pick. Clearing the flag in-effect is the whole point — we cannot move it to the picking event handler because the picker doesn't know if all tabs are answered.
    setAutoSubmitArmed(false)
    void submit()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSubmitArmed, selections, otherText])

  async function submit() {
    if (!allAnswered() || submitting) return
    setSubmitting(true)
    setSubmitError(null)
    const content = formatSummary()
    console.info('[harness tool respond] AskUserQuestion submit', {
      sessionUid,
      toolUseId,
      length: content.length,
    })
    try {
      if (permissionRequestId) {
        await invoke('glyph_respond_permission', {
          requestId: permissionRequestId,
          behavior: 'deny',
          message: content,
        })
      } else {
        await invoke('send_tool_result', {
          sessionUid,
          toolUseId,
          content,
          isError: false,
        })
      }
      setSubmitted(true)
      // Arm the AskUserQuestion watchdog (see Session.askUserSubmittedAt
      // comment). App.tsx listens for this and flips the session-level
      // flag so the sdk:result handler can catch a misnarration.
      window.dispatchEvent(
        new CustomEvent('glyph:askuser-submitted', {
          detail: { sessionUid },
        })
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[harness tool respond] AskUserQuestion failed', msg)
      setSubmitError(msg)
    } finally {
      setSubmitting(false)
    }
  }

  // The card is rendered full-width, aligned with the assistant column so
  // the user immediately sees "Claude is asking you something." Border is
  // the same warm amber the running tool pill uses so the visual treatment
  // says "in flight" without re-inventing a color.
  return (
    <div
      dir={i18n.dir()}
      className="rounded-2xl border border-amber-200 bg-amber-50/60 px-5 py-4 shadow-sm max-w-4xl mx-auto w-full"
      data-testid="ask-user-question-card"
    >
      <div className="flex items-center gap-2 mb-3">
        <span className={status === 'running' && !frozen ? 'animate-pulse' : ''}>
          {frozen ? '✓' : '❓'}
        </span>
        <span className="text-sm font-semibold text-amber-900">
          {frozen ? tr('askUser.headerSent') : tr('askUser.headerAsking')}
        </span>
      </div>

      {/* Phase 2 polish: tab strip for multi-question case (matches VS Code
          Claude extension's AskUserQuestion UI). Each tab shows the question
          header + a status dot (✓ when complete). Only the active tab's body
          is rendered below. Single-question case skips this entirely. */}
      {questions.length > 1 && (
        <div
          dir={i18n.dir()}
          className="flex items-stretch gap-1 mb-4 border-b border-amber-200/70 overflow-x-auto"
          role="tablist"
        >
          {questions.map((q, qi) => {
            const active = qi === activeTabIndex
            const cur = selections[q.question]
            const isComplete = (() => {
              if (cur instanceof Set) {
                if (cur.size === 0) return false
                if (cur.has('__other__') && !(otherText[q.question] || '').trim())
                  return false
                return true
              }
              if (cur === '__other__')
                return Boolean((otherText[q.question] || '').trim())
              return Boolean(cur)
            })()
            return (
              <button
                key={qi}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTabIndex(qi)}
                className={`px-3 py-1.5 text-[13px] font-medium border-b-2 -mb-[1px] whitespace-nowrap transition cursor-pointer ${
                  active
                    ? 'border-amber-600 text-amber-900'
                    : 'border-transparent text-fg-2 hover:text-fg-1 hover:border-amber-300'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span dir="auto">{q.header}</span>
                  {isComplete && (
                    <span
                      className={`inline-block w-1.5 h-1.5 rounded-full ${
                        active ? 'bg-emerald-600' : 'bg-emerald-500/70'
                      }`}
                    />
                  )}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div className="space-y-5">
        {questions.map((q, qi) => {
          // In multi-question mode, hide all tabs except the active one. The
          // qi index is preserved so the body code (selections, otherText
          // keys, "Other" logic) stays untouched.
          if (questions.length > 1 && qi !== activeTabIndex) return null
          const multi = Boolean(q.multiSelect)
          return (
            <div key={qi} className="space-y-2">
              <div className="flex items-baseline gap-2">
                <span className="inline-block rounded-full bg-amber-200/70 text-amber-900 text-[10px] font-mono px-2 py-0.5">
                  {q.header}
                </span>
                <p className="text-[15px] font-medium text-fg-1" dir="auto">
                  {q.question}
                </p>
              </div>
              <div className="grid gap-1.5">
                {q.options.map((opt, oi) => {
                  const picked = isPicked(q.question, opt.label)
                  const recommended = isRecommendedLabel(opt.label)
                  return (
                    <button
                      key={oi}
                      type="button"
                      disabled={frozen}
                      onClick={() => {
                        if (multi) toggleMulti(q.question, opt.label)
                        else pickSingle(q.question, opt.label)
                      }}
                      className={`text-start rounded-lg border px-3 py-2 transition ${
                        picked
                          ? 'border-amber-500 bg-white shadow-sm ring-2 ring-amber-300/60'
                          : recommended
                          ? 'border-amber-300 bg-amber-50/40 hover:bg-white'
                          : 'border-bg-3 bg-white/70 hover:bg-white'
                      } ${frozen ? 'opacity-70 cursor-default' : 'cursor-pointer'}`}
                    >
                      <div className="flex items-start gap-2">
                        <span
                          className={`mt-1 inline-flex items-center justify-center shrink-0 ${
                            multi ? 'rounded-[4px]' : 'rounded-full'
                          } w-4 h-4 border ${
                            picked ? 'bg-amber-500 border-amber-500 text-white' : 'border-fg-3'
                          }`}
                        >
                          {picked && <span className="text-[10px] leading-none">✓</span>}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-medium text-fg-1" dir="auto">
                              {cleanLabel(opt.label)}
                            </span>
                            {recommended && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 text-white text-[10px] font-semibold px-1.5 py-0.5 leading-none">
                                {tr('askUser.recommendedBadge')}
                              </span>
                            )}
                          </div>
                          {opt.description && (
                            <div className="text-[13px] text-fg-2 mt-0.5" dir="auto">
                              {opt.description}
                            </div>
                          )}
                        </div>
                      </div>
                    </button>
                  )
                })}
                {/* "Other" free-text — always offered per AskUserQuestion spec. */}
                <button
                  type="button"
                  disabled={frozen}
                  onClick={() => {
                    if (multi) toggleMulti(q.question, '__other__')
                    else pickSingle(q.question, '__other__')
                  }}
                  className={`text-start rounded-lg border border-dashed px-3 py-2 transition ${
                    isPicked(q.question, '__other__')
                      ? 'border-amber-500 bg-white ring-2 ring-amber-300/60'
                      : 'border-fg-3/40 bg-white/40 hover:bg-white/70'
                  } ${frozen ? 'opacity-70 cursor-default' : 'cursor-pointer'}`}
                >
                  <div className="text-sm text-fg-2">{tr('askUser.otherOption')}</div>
                  {isPicked(q.question, '__other__') && (
                    <input
                      autoFocus
                      disabled={frozen}
                      value={otherText[q.question] || ''}
                      onChange={(e) =>
                        setOtherText((t) => ({ ...t, [q.question]: e.target.value }))
                      }
                      placeholder={tr('askUser.otherPlaceholder')}
                      dir="auto"
                      className="mt-2 w-full rounded-md border border-bg-3 px-2 py-1 text-sm bg-white text-fg-1 focus:outline-none focus:ring-2 focus:ring-amber-300"
                      onClick={(e) => e.stopPropagation()}
                    />
                  )}
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="text-[12px] text-fg-2">
          {frozen
            ? tr('askUser.statusSent')
            : tr('askUser.statusPrompt')}
        </div>
        <button
          type="button"
          disabled={!allAnswered() || submitting || frozen}
          onClick={submit}
          className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
            !allAnswered() || submitting || frozen
              ? 'bg-bg-3 text-fg-3 cursor-not-allowed'
              : 'bg-amber-600 text-white hover:bg-amber-700 shadow-sm'
          }`}
        >
          {submitting ? tr('askUser.submitting') : frozen ? tr('askUser.submitted') : tr('askUser.submit')}
        </button>
      </div>
      {submitError && (
        <div
          className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700"
          dir="auto"
        >
          {tr('askUser.submitError')} {submitError}
        </div>
      )}
    </div>
  )
}

// Phase 3 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// (focused plan: _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md):
// the if/else chain that used to live inside ToolBubble is now declarative
// here. Adding a 5th harness tool means one new entry, not one new branch
// buried in dispatch logic. The shape mirrors src-tauri/src/harness.rs so
// "this tool needs a UI response" is encoded once on each side.
//
// Why inline in App.tsx instead of a new src/harness/registry.tsx file:
// every render function points at a card component (AskUserQuestionCard,
// ExitPlanModeCard, ...) defined IN App.tsx. Pulling the registry out
// without first extracting the cards would create a circular dep. When
// the cards eventually move into src/harness/*, the map moves with them.
interface ToolHandler {
  // True if the harness stream is waiting on Glyph to post a tool_result
  // (AskUserQuestion, ExitPlanMode). Display-only handlers (TodoWrite,
  // Tasks panel) set false. Mirrors harness::ToolMeta::requires_response
  // on the Rust side — keep the two in sync when adding a new entry.
  requiresResponse: boolean
  // React 19 removed the global JSX namespace; ReactElement is the
  // type returned by JSX expressions and is API-stable across React majors.
  render: (message: ChatMessage, sessionUid: string) => ReactElement
}

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  AskUserQuestion: {
    requiresResponse: true,
    render: (message, sessionUid) => (
      <AskUserQuestionCard
        sessionUid={sessionUid}
        toolUseId={message.tool!.tool_use_id || ''}
        permissionRequestId={message.tool!.permission_request_id}
        input={message.tool!.input as unknown as AskUserQuestionInput}
        status={message.tool!.status}
      />
    ),
  },
  // TodoWrite renders as a live checklist instead of a pill. Auto-allowed
  // at the MCP level (no UI permission flow needed), so it arrives via
  // sdk:tool_use just like Bash/Read/etc., but the model's intent is
  // *display* — the user wants to see the todos, not just know it ran.
  // See _plans/2026-05-20-stream-json-observed-contract.md.
  TodoWrite: {
    requiresResponse: false,
    render: (message) => (
      <TodoWriteCard input={message.tool!.input as unknown as TodoWriteInput} />
    ),
  },
  // Synthetic aggregator bubble for the Task* family. Created by the
  // sdk:tool_use listener (not by claude) to consolidate multiple
  // TaskCreate / TaskUpdate / Task* calls into one panel. The name is
  // private to Glyph so claude can't emit it accidentally.
  [TASKS_PANEL_TOOL_NAME]: {
    requiresResponse: false,
    render: (message) => (
      <TasksPanelCard input={message.tool!.input as unknown as TasksPanelInput} />
    ),
  },
  // ExitPlanMode arrives via the MCP permission bridge with
  // tool_input={plan:"<markdown>"}. The card renders the plan and offers
  // 5 next-step buttons; the chosen action is sent back via
  // glyph_respond_permission as deny+message (same pattern as
  // AskUserQuestion) — the message wording tells the model which mode
  // to continue in.
  ExitPlanMode: {
    requiresResponse: true,
    render: (message) => (
      <ExitPlanModeCard
        permissionRequestId={message.tool!.permission_request_id}
        input={message.tool!.input as unknown as ExitPlanModeInput}
        status={message.tool!.status}
      />
    ),
  },
}

function resolveToolHandler(name: string): ToolHandler | null {
  return TOOL_HANDLERS[name] ?? null
}

function ToolBubble({
  message,
  sessionUid,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  // Phase 1: session uid threaded so interactive tool bubbles can call
  // send_tool_result. The simple Bash/Read/Edit/Grep pill path ignores it.
  sessionUid: string
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  const tool = message.tool
  if (!tool) return null
  // Registry lookup first — covers the four dedicated cards
  // (AskUserQuestion, TodoWrite, Tasks panel, ExitPlanMode). The catch-all
  // and generic-pill branches below cover the rest.
  const handler = resolveToolHandler(tool.name)
  if (handler) {
    console.info('[harness tool render]', {
      name: tool.name,
      requiresResponse: handler.requiresResponse,
    })
    return handler.render(message, sessionUid)
  }
  // Phase 5b: catch-all for ANY tool that arrived via the MCP permission
  // bridge but doesn't have a dedicated handler above. Without this branch
  // the user would see a frozen pill and claude would block on stdin
  // forever — see _plans/2026-05-20-claude-harness-coverage-infrastructure.md.
  if (tool.permission_request_id && tool.status === 'running') {
    console.info('[harness tool render] stuck-session fallback', {
      name: tool.name,
      requestId: tool.permission_request_id,
    })
    return (
      <StuckSessionCard
        permissionRequestId={tool.permission_request_id}
        toolName={tool.name}
        input={tool.input}
        status={tool.status}
      />
    )
  }
  const status = tool.status
  // ToolBubble renders only the tool name and a 1-line summary. The full
  // tool.input JSON and tool.output text aren't shown - so engine matches
  // in those fields can't be highlighted inline. We surface them as a
  // small badge instead so the user knows the bubble has hidden hits.
  const nameMatches = matchesForField(findHighlights, 'tool.name')
  const inputMatches = matchesForField(findHighlights, 'tool.input')
  const outputMatches = matchesForField(findHighlights, 'tool.output')
  const hiddenMatchCount = inputMatches.length + outputMatches.length
  const nameActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'tool.name'
      ? findActiveMatch.localIndex
      : null
  const icon =
    status === 'running' ? '⏳' : status === 'done' ? '✓' : '✗'
  const color =
    status === 'running'
      ? 'text-amber-700 bg-amber-50 border-amber-200'
      : status === 'done'
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : 'text-red-700 bg-red-50 border-red-200'
  const summary = (() => {
    const i = tool.input
    if (tool.name === 'WebSearch' && typeof i.query === 'string') return i.query
    if (tool.name === 'WebFetch' && typeof i.url === 'string') return i.url
    if (
      (tool.name === 'Read' || tool.name === 'Edit' || tool.name === 'Write') &&
      typeof i.file_path === 'string'
    )
      return i.file_path
    if (tool.name === 'Bash' && typeof i.command === 'string') return i.command
    if (tool.name === 'PowerShell' && typeof i.command === 'string') return i.command
    if (tool.name === 'Grep' && typeof i.pattern === 'string') return i.pattern
    if (tool.name === 'Glob' && typeof i.pattern === 'string') return i.pattern
    // Subagent / background-task family: surface enough of the input that the
    // user can tell what each pill *is* without expanding it. TaskCreate has
    // description + subagent_type; TaskUpdate carries a status change; the
    // rest reference a task_id. Without this Glyph stacks identical green
    // `✓ TaskCreate` pills (reported 2026-05-20) — not a Glyph bug strictly,
    // but a UX gap we can close trivially by reading the input.
    if (tool.name === 'TaskCreate') {
      const desc = typeof i.description === 'string' ? i.description.trim() : ''
      const sub = typeof i.subagent_type === 'string' ? i.subagent_type : ''
      if (desc && sub) return `${sub} · ${desc}`
      if (desc) return desc
      if (sub) return sub
      return ''
    }
    if (tool.name === 'TaskUpdate') {
      const tid = typeof i.task_id === 'string' ? i.task_id.slice(0, 8) : ''
      const st = typeof i.status === 'string' ? i.status : ''
      if (tid && st) return `${tid} → ${st}`
      if (st) return st
      if (tid) return tid
      return ''
    }
    if (
      (tool.name === 'TaskGet' ||
        tool.name === 'TaskOutput' ||
        tool.name === 'TaskStop') &&
      typeof i.task_id === 'string'
    ) {
      return i.task_id.slice(0, 8)
    }
    if (tool.name === 'TaskList') return 'list active tasks'
    // Skill / agent invocation
    if (tool.name === 'Skill' && typeof i.skill === 'string') return i.skill
    if (tool.name === 'Agent') {
      const desc = typeof i.description === 'string' ? i.description : ''
      const sub = typeof i.subagent_type === 'string' ? i.subagent_type : ''
      if (sub && desc) return `${sub} · ${desc}`
      return sub || desc
    }
    return ''
  })()
  return (
    <div dir="rtl" className="flex justify-end">
      <div
        dir="ltr"
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-mono max-w-2xl ${color}`}
      >
        <span className={status === 'running' ? 'animate-pulse' : ''}>{icon}</span>
        <span className="font-semibold">
          <HighlightedText
            text={tool.name}
            matches={nameMatches}
            activeLocalIndex={nameActiveLocalIndex}
            messageId={message.id}
            field="tool.name"
          />
        </span>
        {summary && (
          <span className="truncate text-fg-2 max-w-[400px]">{summary}</span>
        )}
        {hiddenMatchCount > 0 && (
          <span
            className="bg-yellow-200 text-yellow-900 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none"
            title={i18n.t('chat:tool.hiddenMatchesTitle', { count: hiddenMatchCount })}
          >
            +{hiddenMatchCount}
          </span>
        )}
        {/* v0.2 #5: subagent badge — surfaces when the tool_use was
            emitted by a subagent rather than the primary turn. Truncated
            id is enough to correlate visually with the Agent pill above. */}
        {tool.parent_tool_use_id && (
          <span
            dir="ltr"
            className="bg-purple-100 text-purple-700 rounded-full px-1.5 py-0.5 text-[10px] font-mono leading-none"
            title={`via subagent ${tool.parent_tool_use_id}`}
          >
            ↳ subagent
          </span>
        )}
      </div>
    </div>
  )
}

// First Pattern A reference implementation (per _plans/2026-05-15-glyph-
// unified-ui.md): an inline modal that collects user input, sends a prompt
// to claude in the background via `glyph_oneshot_prompt`, writes the result
// to `<workspace>/CLAUDE.md`, and surfaces a notice in the chat on success.
// Claude is the engine; Glyph is the wrapper.
interface InitModalProps {
  cwd: string
  defaultProjectName: string
  onClose: () => void
  onSuccess: (claudeMdPath: string) => void
}

function InitModal({
  cwd,
  defaultProjectName,
  onClose,
  onSuccess,
}: InitModalProps) {
  const { t: tr } = useTranslation('modals')
  const [projectName, setProjectName] = useState(defaultProjectName)
  const [language, setLanguage] = useState('')
  const [framework, setFramework] = useState('')
  const [description, setDescription] = useState('')
  const [conventions, setConventions] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstFieldRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    firstFieldRef.current?.focus()
    firstFieldRef.current?.select()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const composePrompt = () => {
    const lines = [
      `You are generating a CLAUDE.md file for a project so future Claude Code sessions have the context they need.`,
      ``,
      `Project name: ${projectName.trim() || defaultProjectName}`,
      `Workspace path: ${cwd}`,
    ]
    if (language.trim()) lines.push(`Primary language: ${language.trim()}`)
    if (framework.trim()) lines.push(`Framework / stack: ${framework.trim()}`)
    if (description.trim()) {
      lines.push(``, `Description:`, description.trim())
    }
    if (conventions.trim()) {
      lines.push(``, `Conventions the user wants enforced:`, conventions.trim())
    }
    lines.push(
      ``,
      `Generate a concise, well-structured CLAUDE.md following the common pattern:`,
      `1. A 1-paragraph overview of what this project is.`,
      `2. Tech stack and key dependencies.`,
      `3. Codebase structure - important directories and files.`,
      `4. Build / test / lint / run commands.`,
      `5. Coding conventions specific to this codebase.`,
      `6. Anything else a new contributor would need to know in their first hour.`,
      ``,
      `Reply with the raw markdown content only - no preamble, no surrounding code fences, no explanations.`,
      `If you are uncertain about a section because the user didn't supply enough info, include a TODO line in that section that the user can fill in later.`
    )
    return lines.join('\n')
  }

  const handleGenerate = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const prompt = composePrompt()
      const markdown = await invoke<string>('glyph_oneshot_prompt', {
        prompt,
        cwd,
        model: null,
        // PR4: oneshot has no owning session here (it's the
        // /think-with-me action), so let the backend pick the default
        // account. PR4 polish could route to the active tab's account.
        accountId: null,
      })
      // Trim a wrapping code fence if claude ignored the instruction.
      let content = markdown.trim()
      if (content.startsWith('```')) {
        const firstNewline = content.indexOf('\n')
        if (firstNewline !== -1) content = content.slice(firstNewline + 1)
        if (content.endsWith('```')) {
          content = content.slice(0, content.lastIndexOf('```')).trimEnd()
        }
      }
      const sep = cwd.includes('\\') ? '\\' : '/'
      const claudeMdPath = cwd.endsWith(sep)
        ? `${cwd}CLAUDE.md`
        : `${cwd}${sep}CLAUDE.md`
      await invoke('write_file', { path: claudeMdPath, content })
      onSuccess(claudeMdPath)
    } catch (e) {
      setError(String(e))
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-lg w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('init.title')}
          </h2>
          <button
            onClick={onClose}
            disabled={busy}
            className="text-fg-3 hover:text-fg-1 text-xl leading-none disabled:opacity-40"
            aria-label={tr('init.closeAria')}
          >
            ×
          </button>
        </div>

        <div className="px-6 py-4 space-y-3 text-sm">
          <p className="text-xs text-fg-2 leading-relaxed">
            {tr('init.intro1')}{' '}
            <code className="bg-surface-2 px-1 rounded font-mono">CLAUDE.md</code>{' '}
            {tr('init.intro2')}
          </p>

          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">{tr('init.projectName')}</span>
            <input
              ref={firstFieldRef}
              dir="auto"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              disabled={busy}
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs text-fg-2 block mb-1">{tr('init.primaryLanguage')}</span>
              <input
                dir="auto"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                disabled={busy}
                placeholder="TypeScript / Rust / Python..."
                className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
              />
            </label>
            <label className="block">
              <span className="text-xs text-fg-2 block mb-1">{tr('init.framework')}</span>
              <input
                dir="auto"
                value={framework}
                onChange={(e) => setFramework(e.target.value)}
                disabled={busy}
                placeholder="React / Vite / Tauri..."
                className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">{tr('init.description')}</span>
            <textarea
              dir="auto"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={busy}
              rows={2}
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none resize-none disabled:bg-surface-1"
            />
          </label>

          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">
              {tr('init.conventions')}
            </span>
            <textarea
              dir="auto"
              value={conventions}
              onChange={(e) => setConventions(e.target.value)}
              disabled={busy}
              rows={3}
              placeholder={tr('init.conventionsPlaceholder')}
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none resize-none disabled:bg-surface-1"
            />
          </label>

          {error && (
            <div className="text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 text-xs whitespace-pre-wrap">
              {error}
            </div>
          )}
        </div>

        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-start gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="text-sm px-4 py-1.5 rounded-lg border border-strong hover:bg-surface-0 disabled:opacity-50"
          >
            {tr('init.cancel')}
          </button>
          <button
            onClick={handleGenerate}
            disabled={busy}
            className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-border-strong"
          >
            {busy ? tr('init.submitBusy') : tr('init.submitIdle')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Read-only keybindings reference (Pattern A modal). Glyph-native equivalent
// of the CLI's /keybindings - but where the CLI configures terminal-side key
// behaviour that doesn't translate to a WebView, this modal documents the
// keys Glyph itself listens for. Static content; editing comes later if a
// user actually asks for remapping.
interface KeybindingsModalProps {
  onClose: () => void
}

// Cmd/Ctrl+K command palette. Anywhere in Glyph, the user hits Cmd+K and a
// searchable list of every known slash command pops up. Type to filter,
// arrow keys to navigate, Enter to dispatch - same machinery the in-
// composer `/` palette uses, but globally available and not tied to the
// composer's focus state.
interface CommandPaletteProps {
  items: PaletteItem[]
  onPick: (item: PaletteItem) => void
  onClose: () => void
}

function CommandPalette({ items, onPick, onClose }: CommandPaletteProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph cmdk] palette rendered', { itemCount: items.length })
  const [query, setQuery] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (i) =>
        i.value.toLowerCase().includes(q) ||
        i.label.toLowerCase().includes(q) ||
        (i.description ?? '').toLowerCase().includes(q),
    )
  }, [items, query])
  // Clamp idx to filtered length whenever the filter changes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: clamps cursor when filter shrinks the list; gated by `idx >= filtered.length` so it bails when the index is already valid.
    if (idx >= filtered.length) setIdx(Math.max(0, filtered.length - 1))
  }, [filtered.length, idx])
  const submit = () => {
    const item = filtered[idx]
    if (item) {
       
      console.info('[glyph cmdk] picked', { value: item.value, kind: item.kind })
      onPick(item)
    }
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[70vh]"
      >
        <div className="px-4 py-3 border-b border-default">
          <input
            ref={inputRef}
            value={query}
            dir="auto"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.defaultPrevented) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIdx((i) => Math.min(filtered.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIdx((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
            placeholder={tr('commandPalette.placeholder')}
            className="w-full bg-surface-1 border border-default rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <div className="overflow-y-auto flex-1" role="listbox">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-sm text-fg-2 text-center">
              {tr('commandPalette.noResults')}
            </div>
          ) : (
            filtered.map((item, i) => {
              const style = PALETTE_KIND_STYLE[item.kind]
              const isSelected = i === idx
              return (
                <button
                  key={`${item.kind}:${item.value}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => {
                    setIdx(i)
                    submit()
                  }}
                  className={`w-full text-right flex items-center gap-3 px-4 py-2 text-sm ${
                    isSelected ? 'bg-blue-50 dark:bg-blue-900/40' : 'hover:bg-surface-1'
                  }`}
                >
                  <span
                    className={`inline-block min-w-[44px] text-center text-[10px] font-medium uppercase tracking-wide rounded px-1.5 py-0.5 shrink-0 ${style.bg} ${style.text}`}
                  >
                    {style.label}
                  </span>
                  <span dir="ltr" className="font-mono text-fg-1 shrink-0">
                    /{item.label}
                  </span>
                  {item.description && (
                    <span dir="auto" className="text-fg-2 text-[12px] truncate">
                      {item.description}
                    </span>
                  )}
                </button>
              )
            })
          )}
        </div>
        <div className="px-4 py-2 border-t border-default bg-surface-1 text-[11px] text-fg-2 flex items-center justify-between" dir="ltr">
          <span>↑↓ navigate · Enter to run · Esc to close</span>
          <span className="font-mono">{filtered.length} / {items.length}</span>
        </div>
      </div>
    </div>
  )
}

// Cmd/Ctrl+P session quick-switcher. Lists open tabs + archived sessions
// filtered by title. Picking an open tab activates it; picking an
// archived entry reopens it as a new tab (same as Ctrl+Shift+T but with
// search).
interface SessionSwitcherItem {
  uid: string
  title: string
  kind: 'open' | 'archived'
  subtitle: string
  source: Session
}
interface SessionSwitcherProps {
  items: SessionSwitcherItem[]
  onPick: (item: SessionSwitcherItem) => void
  onClose: () => void
}

function SessionSwitcher({ items, onPick, onClose }: SessionSwitcherProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph cmdp] switcher rendered', { itemCount: items.length })
  const [query, setQuery] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.subtitle.toLowerCase().includes(q),
    )
  }, [items, query])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: clamps cursor when filter shrinks the list; gated by `idx >= filtered.length` so it bails when the index is already valid.
    if (idx >= filtered.length) setIdx(Math.max(0, filtered.length - 1))
  }, [filtered.length, idx])
  const submit = () => {
    const item = filtered[idx]
    if (item) {

      console.info('[glyph cmdp] picked', { uid: item.uid, kind: item.kind })
      onPick(item)
    }
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[70vh]"
      >
        <div className="px-4 py-3 border-b border-default">
          <input
            ref={inputRef}
            value={query}
            dir="auto"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.defaultPrevented) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIdx((i) => Math.min(filtered.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIdx((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
            placeholder={tr('sessionSwitcher.placeholder')}
            className="w-full bg-surface-1 border border-default rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <div className="overflow-y-auto flex-1" role="listbox">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-sm text-fg-2 text-center">
              {tr('sessionSwitcher.noResults')}
            </div>
          ) : (
            filtered.map((item, i) => {
              const isSelected = i === idx
              return (
                <button
                  key={`${item.kind}:${item.uid}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => {
                    setIdx(i)
                    submit()
                  }}
                  className={`w-full text-right flex items-center gap-3 px-4 py-2 text-sm ${
                    isSelected ? 'bg-blue-50 dark:bg-blue-900/40' : 'hover:bg-surface-1'
                  }`}
                >
                  <span
                    className={`inline-block min-w-[60px] text-center text-[10px] font-medium uppercase tracking-wide rounded px-1.5 py-0.5 shrink-0 ${
                      item.kind === 'open'
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-surface-3 text-fg-2'
                    }`}
                  >
                    {item.kind === 'open' ? tr('sessionSwitcher.badgeOpen') : tr('sessionSwitcher.badgeArchived')}
                  </span>
                  <span dir="auto" className="text-fg-1 font-medium truncate flex-1">
                    {item.title}
                  </span>
                  <span dir="ltr" className="text-[11px] text-fg-3 font-mono shrink-0">
                    {item.subtitle}
                  </span>
                </button>
              )
            })
          )}
        </div>
        <div className="px-4 py-2 border-t border-default bg-surface-1 text-[11px] text-fg-2 flex items-center justify-between" dir="ltr">
          <span>↑↓ navigate · Enter to switch · Esc to close</span>
          <span className="font-mono">{filtered.length} / {items.length}</span>
        </div>
      </div>
    </div>
  )
}

function KeybindingsModal({ onClose }: KeybindingsModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph keybindings] KeybindingsModal rendered')
  useEffect(() => {

    console.info('[glyph keybindings] modal mounted - Esc to close')
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)

      console.info('[glyph keybindings] modal unmounted')
    }
  }, [onClose])

  // Grouped reference. Description column gets the active UI language;
  // keys are Latin so they read LTR inside an RTL row - dir="ltr" on the
  // kbd cell keeps the visual order natural.
  const groups: Array<{ title: string; rows: Array<{ keys: string; desc: string }> }> = [
    {
      title: tr('keybindings.sessions.title'),
      rows: [
        { keys: 'Ctrl/Cmd + T', desc: tr('keybindings.sessions.newSession') },
        { keys: 'Ctrl/Cmd + Shift + T', desc: tr('keybindings.sessions.reopenLast') },
        { keys: 'Ctrl/Cmd + W', desc: tr('keybindings.sessions.closeActive') },
        { keys: 'Ctrl/Cmd + Tab', desc: tr('keybindings.sessions.nextSession') },
        { keys: 'Ctrl/Cmd + Shift + Tab', desc: tr('keybindings.sessions.previousSession') },
        { keys: 'Ctrl/Cmd + 1..8', desc: tr('keybindings.sessions.byNumber') },
        { keys: 'Ctrl/Cmd + 9', desc: tr('keybindings.sessions.lastSession') },
        { keys: 'Ctrl/Cmd + K', desc: tr('keybindings.sessions.paletteGlobal') },
        { keys: 'Ctrl/Cmd + P', desc: tr('keybindings.sessions.sessionSearch') },
      ],
    },
    {
      title: tr('keybindings.composer.title'),
      rows: [
        { keys: 'Enter', desc: tr('keybindings.composer.enter') },
        { keys: 'Shift + Enter', desc: tr('keybindings.composer.shiftEnter') },
        { keys: 'Ctrl/Cmd + Enter', desc: tr('keybindings.composer.ctrlEnter') },
        { keys: '/', desc: tr('keybindings.composer.slash') },
        { keys: '@', desc: tr('keybindings.composer.atSign') },
      ],
    },
    {
      title: tr('keybindings.palette.title'),
      rows: [
        { keys: '↑ / ↓', desc: tr('keybindings.palette.navigate') },
        { keys: 'Enter / Tab', desc: tr('keybindings.palette.activate') },
        { keys: 'Esc', desc: tr('keybindings.palette.closeKeep') },
      ],
    },
    {
      title: tr('keybindings.pickers.title'),
      rows: [
        { keys: '↑ / ↓', desc: tr('keybindings.pickers.navigate') },
        { keys: 'Enter', desc: tr('keybindings.pickers.select') },
        { keys: 'Esc', desc: tr('keybindings.pickers.escClose') },
        { keys: tr('keybindings.pickers.backdropLabel'), desc: tr('keybindings.pickers.backdropClose') },
      ],
    },
    {
      title: tr('keybindings.voice.title'),
      rows: [
        { keys: tr('keybindings.voice.micClickLabel'), desc: tr('keybindings.voice.micClickAction') },
        { keys: tr('keybindings.voice.micRightClickLabel'), desc: tr('keybindings.voice.micRightClickAction') },
        { keys: tr('keybindings.voice.silenceLabel'), desc: tr('keybindings.voice.silenceAction') },
      ],
    },
    {
      title: tr('keybindings.files.title'),
      rows: [
        { keys: tr('keybindings.files.ctrlClickLabel'), desc: tr('keybindings.files.ctrlClickAction') },
        { keys: tr('keybindings.files.shiftClickLabel'), desc: tr('keybindings.files.shiftClickAction') },
        { keys: tr('keybindings.files.dragLabel'), desc: tr('keybindings.files.dragAction') },
        { keys: tr('keybindings.files.rightClickLabel'), desc: tr('keybindings.files.rightClickAction') },
      ],
    },
    {
      title: tr('keybindings.general.title'),
      rows: [
        { keys: 'F12', desc: tr('keybindings.general.devtools') },
        { keys: 'Ctrl + R', desc: tr('keybindings.general.reload') },
        { keys: 'F11', desc: tr('keybindings.general.fullscreen') },
      ],
    },
  ]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('keybindings.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('keybindings.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {groups.map((group) => (
            <section key={group.title} className="mb-5 last:mb-1">
              <h3 className="text-sm font-semibold text-fg-1 mb-2">
                {group.title}
              </h3>
              <div className="text-sm">
                {group.rows.map((row) => (
                  <div
                    key={row.keys}
                    className="flex items-center justify-between gap-4 py-1.5 border-b border-default last:border-b-0"
                  >
                    <span className="text-fg-1 flex-1">{row.desc}</span>
                    <span
                      dir="ltr"
                      className="font-mono text-xs px-2 py-0.5 rounded bg-surface-2 border border-default text-fg-1 shrink-0"
                    >
                      {row.keys}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 text-xs text-fg-2">
          {tr('keybindings.footer')}
        </div>
      </div>
    </div>
  )
}

// Single-field rename modal for the active session's title. The CLI's
// /rename does the same against its session log; in Glyph the per-tab title
// is purely a UI affordance (it's what shows in the TabStrip), so this is a
// frontend-only state edit. Submit on Enter, cancel on Esc.
interface SessionRenameModalProps {
  current: string
  onSubmit: (next: string) => void
  onClose: () => void
}

function SessionRenameModal({ current, onSubmit, onClose }: SessionRenameModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph rename] SessionRenameModal rendered', { current })
  const [value, setValue] = useState(current)
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
     
    console.info('[glyph rename] modal mounted')
    inputRef.current?.focus()
    inputRef.current?.select()
    return () => {
       
      console.info('[glyph rename] modal unmounted')
    }
  }, [])
  const submit = () => {
    const trimmed = value.trim()
    if (!trimmed) {
       
      console.info('[glyph rename] submit blocked - empty value')
      return
    }
     
    console.info('[glyph rename] submit', { from: current, to: trimmed })
    onSubmit(trimmed)
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('rename.title')}
          </h2>
        </div>
        <div className="px-6 py-4">
          <input
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.defaultPrevented) return
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
            dir="auto"
            className="w-full text-sm border border-strong rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            placeholder={tr('rename.placeholder')}
          />
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-start gap-2">
          <button
            onClick={onClose}
            className="text-sm px-4 py-1.5 rounded-lg border border-strong hover:bg-surface-0"
          >
            {tr('rename.cancel')}
          </button>
          <button
            onClick={submit}
            disabled={!value.trim()}
            className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-border-strong"
          >
            {tr('rename.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Per-session goal editor. `/goal` opens this on the active session. The
// string is stored on session.goal and prepended to every outgoing prompt
// as `[Active session goal]: <text>`. A blank submit clears the goal.
interface GoalModalProps {
  current: string | null
  onSubmit: (next: string | null) => void
  onClose: () => void
}

function GoalModal({ current, onSubmit, onClose }: GoalModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph goal] GoalModal rendered', { hasCurrent: !!current })
  const [value, setValue] = useState(current ?? '')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => {
     
    console.info('[glyph goal] modal mounted')
    inputRef.current?.focus()
    inputRef.current?.select()
    return () => {
       
      console.info('[glyph goal] modal unmounted')
    }
  }, [])
  const submit = () => {
    const trimmed = value.trim()
     
    console.info('[glyph goal] submit', { willClear: !trimmed, length: trimmed.length })
    onSubmit(trimmed || null)
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-lg w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('goal.title')}
          </h2>
          <p className="text-xs text-fg-2 mt-1">
            {tr('goal.body')}
          </p>
        </div>
        <div className="px-6 py-4">
          <textarea
            ref={inputRef}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.defaultPrevented) return
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                submit()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
            dir="auto"
            rows={4}
            className="w-full text-sm border border-strong rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 resize-none"
            placeholder={tr('goal.placeholder')}
          />
          <div className="text-[11px] text-fg-3 mt-1">
            {tr('goal.hint')}
          </div>
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-start gap-2">
          <button
            onClick={onClose}
            className="text-sm px-4 py-1.5 rounded-lg border border-strong hover:bg-surface-0"
          >
            {tr('goal.cancel')}
          </button>
          <button
            onClick={submit}
            className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
          >
            {value.trim() ? tr('goal.save') : tr('goal.clear')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Git branch picker for /branch. Loads `git branch -a` via Rust on mount,
// shows local branches (top section) and remote-tracking branches (bottom),
// marks the current branch, and lets the user click to checkout.
interface GitBranchRow {
  name: string
  is_current: boolean
  is_remote: boolean
  upstream: string | null
  last_commit_date: string
}
interface BranchPickerModalProps {
  cwd: string
  onCheckout: (branch: string) => void
  onClose: () => void
}

function BranchPickerModal({ cwd, onCheckout, onClose }: BranchPickerModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph branch] BranchPickerModal rendered', { cwd })
  const [branches, setBranches] = useState<GitBranchRow[] | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
     
    console.info('[glyph branch] modal mounted - fetching branches')
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke glyph_git_branches', { cwd })
        const result = await invoke<{ branches: GitBranchRow[]; current: string | null }>(
          'glyph_git_branches',
          { cwd }
        )
         
        console.info('[glyph backend] glyph_git_branches result', {
          count: result.branches.length,
          current: result.current,
        })
        if (cancelled) return
        setBranches(result.branches)
        setCurrent(result.current)
      } catch (e) {
         
        console.error('[glyph branch] glyph_git_branches failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph branch] modal unmounted')
    }
  }, [cwd, onClose])

  const local = (branches ?? []).filter((b) => !b.is_remote && !b.name.startsWith('remotes/'))
  const remote = (branches ?? []).filter((b) => b.is_remote || b.name.startsWith('remotes/'))

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('branch.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('branch.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {loadError}
            </div>
          )}
          {branches == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('branch.loading')}</div>
          )}
          {branches != null && local.length === 0 && remote.length === 0 && (
            <div className="text-sm text-fg-2">
              {tr('branch.empty')}
            </div>
          )}
          {local.length > 0 && (
            <section className="mb-4">
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-1">
                {tr('branch.local')}
              </h3>
              <div className="text-sm">
                {local.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    onClick={() => {
                       
                      console.info('[glyph branch] pick', { name: b.name, isCurrent: b.is_current })
                      if (b.is_current) {
                        onClose()
                        return
                      }
                      onCheckout(b.name)
                    }}
                    className={`w-full text-right flex items-center gap-2 px-3 py-2 rounded border border-transparent ${
                      b.is_current
                        ? 'bg-emerald-50 dark:bg-emerald-900/30 cursor-default'
                        : 'hover:bg-surface-1 hover:border-default'
                    }`}
                    title={b.upstream ? tr('branch.upstreamTitle', { upstream: b.upstream }) : tr('branch.upstreamNone')}
                  >
                    <span
                      className={`font-mono ${
                        b.is_current ? 'text-emerald-700 font-semibold' : 'text-fg-1'
                      }`}
                      dir="ltr"
                    >
                      {b.is_current ? '★ ' : '  '}
                      {b.name}
                    </span>
                    {b.upstream && (
                      <span
                        dir="ltr"
                        className="text-[11px] text-fg-3 font-mono"
                      >
                        → {b.upstream}
                      </span>
                    )}
                    <span className="ml-auto text-[11px] text-fg-3">
                      {b.last_commit_date.slice(0, 10)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {remote.length > 0 && (
            <section className="mb-2">
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-1">
                Remote
              </h3>
              <div className="text-sm">
                {remote.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    onClick={() => {
                       
                      console.info('[glyph branch] pick (remote)', { name: b.name })
                      // Stripping the `origin/` prefix when the user picks a
                      // remote is intentional - `git checkout <local>` creates
                      // a tracking branch off the matching remote ref when no
                      // local branch by that name exists yet. The user gets
                      // the behaviour they expect ("switch to that branch")
                      // without us needing a separate "track this remote"
                      // affordance.
                      const local = b.name.replace(/^(remotes\/)?[^/]+\//, '')
                      onCheckout(local)
                    }}
                    className="w-full text-right flex items-center gap-2 px-3 py-2 rounded border border-transparent hover:bg-surface-1 hover:border-default"
                  >
                    <span className="font-mono text-fg-1" dir="ltr">
                      {b.name}
                    </span>
                    <span className="ml-auto text-[11px] text-fg-3">
                      {b.last_commit_date.slice(0, 10)}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
        {current && (
          <div className="px-6 py-2 border-t border-default bg-surface-1 text-xs text-fg-2">
            {tr('branch.currentLine')}<span dir="ltr" className="font-mono text-fg-1">{current}</span>
          </div>
        )}
      </div>
    </div>
  )
}

// List installed user skills (each is a directory at ~/.claude/skills/<name>
// containing a SKILL.md). Verified 2026-05-15: on Yoav's machine skills like
// llm-council, hebrew-content-writer, etc. live under ~/.claude/skills/<name>/
// with SKILL.md as the primary file. Clicking a row opens that file in the
// existing FileViewerModal (edit mode) so the user can tweak the skill.
interface SkillsEditorModalProps {
  claudeHome: string
  onOpenFile: (path: string) => void
  onClose: () => void
}

function SkillsEditorModal({ claudeHome, onOpenFile, onClose }: SkillsEditorModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph skills-editor] SkillsEditorModal rendered', { claudeHome })
  const [skills, setSkills] = useState<FsEntry[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
     
    console.info('[glyph skills-editor] modal mounted - listing skills')
    let cancelled = false
    // claudeHome ends in `.claude` with no trailing separator; use whichever
    // separator the home string itself uses so we stay cross-platform.
    const skillsDir =
      claudeHome.includes('\\') ? `${claudeHome}\\skills` : `${claudeHome}/skills`
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke list_directory', { path: skillsDir })
        const entries = await invoke<FsEntry[]>('list_directory', { path: skillsDir })
         
        console.info('[glyph backend] list_directory result', { count: entries.length })
        if (cancelled) return
        // Skills are folders; filter out stray files.
        setSkills(entries.filter((e) => e.is_dir))
      } catch (e) {
         
        console.error('[glyph skills-editor] list_directory failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph skills-editor] modal unmounted')
    }
  }, [claudeHome, onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('skills.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('skills.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {loadError}
            </div>
          )}
          {skills == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('skills.loading')}</div>
          )}
          {skills != null && skills.length === 0 && (
            <div className="text-sm text-fg-2">
              {tr('skills.emptyPrefix')}
              <span dir="ltr" className="font-mono text-xs">
                {claudeHome}/skills/
              </span>
              {tr('skills.emptySuffix')}
            </div>
          )}
          {skills != null && skills.length > 0 && (
            <div className="text-sm">
              {skills.map((s) => {
                const skillFile =
                  claudeHome.includes('\\')
                    ? `${s.path}\\SKILL.md`
                    : `${s.path}/SKILL.md`
                return (
                  <button
                    key={s.path}
                    type="button"
                    onClick={() => {
                       
                      console.info('[glyph skills-editor] pick', { name: s.name, file: skillFile })
                      onOpenFile(skillFile)
                    }}
                    className="w-full text-right flex items-center gap-3 px-3 py-2 rounded border border-transparent hover:bg-surface-1 hover:border-default"
                  >
                    <span aria-hidden>🧠</span>
                    <span className="font-mono text-fg-1" dir="ltr">
                      {s.name}
                    </span>
                    <span className="ml-auto text-[11px] text-fg-3" dir="ltr">
                      SKILL.md
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 text-xs text-fg-2 text-center">
          {tr('skills.footer')}
        </div>
      </div>
    </div>
  )
}

// Hook configuration browser for /hooks. Reads settings.json's top-level
// `hooks` field (verified valid 2026-05-15 via the canonical claude-code-
// settings schema on schemastore.org). Hooks is an object keyed by event
// type (PreToolUse, PostToolUse, UserPromptSubmit, ~30 events) mapping to
// arrays of `{ matcher, hooks: [{type, command|prompt|...}] }`.
//
// Read-only summary by design: a full structured editor would need to know
// every hook handler shape (command/prompt/agent/http/mcp_tool) and 30
// event types. We render the count + matcher previews, with an "ערוך JSON"
// button that hands the user off to FileViewerModal where CodeMirror can
// edit settings.json directly.
interface HooksModalProps {
  claudeHome: string
  onOpenSettings: (path: string) => void
  onClose: () => void
}

interface HookHandler {
  type?: string
  command?: string
  prompt?: string
}
interface HookMatcher {
  matcher?: string
  hooks?: HookHandler[]
}
type HooksMap = Record<string, HookMatcher[] | undefined>

function HooksModal({ claudeHome, onOpenSettings, onClose }: HooksModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph hooks] HooksModal rendered', { claudeHome })
  const sep = claudeHome.includes('\\') ? '\\' : '/'
  const settingsPath = `${claudeHome}${sep}settings.json`
  const [hooks, setHooks] = useState<HooksMap | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  useEffect(() => {
     
    console.info('[glyph hooks] modal mounted - reading settings.json')
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke read_file (for /hooks)', { path: settingsPath })
        const raw = await invoke<string>('read_file', { path: settingsPath })
        const parsed = JSON.parse(raw) as { hooks?: HooksMap }
         
        console.info('[glyph hooks] settings parsed', {
          eventCount: Object.keys(parsed.hooks ?? {}).length,
        })
        if (cancelled) return
        setHooks(parsed.hooks ?? {})
      } catch (e) {
         
        console.error('[glyph hooks] read_file or parse failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph hooks] modal unmounted')
    }
  }, [settingsPath, onClose])

  // Group events into "configured" (has hooks) and "empty/missing" - we
  // only render the configured group by default to keep the modal short.
  // A toggle could show all 30+ supported events but most users only care
  // about what's actually firing.
  const configured: Array<[string, HookMatcher[]]> = hooks
    ? Object.entries(hooks)
        .filter(([, v]) => Array.isArray(v) && v.length > 0)
        .map(([k, v]) => [k, v as HookMatcher[]])
    : []

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('hooks.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('hooks.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {loadError}
            </div>
          )}
          {hooks == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('hooks.loading')}</div>
          )}
          {hooks != null && configured.length === 0 && (
            <div className="text-sm text-fg-2">
              <p>{tr('hooks.emptyHeader')}
                <span dir="ltr" className="font-mono text-xs">
                  {settingsPath}
                </span>
                .
              </p>
              <p className="mt-2 text-xs">
                {tr('hooks.emptyBody')}{' '}
                <code dir="ltr">hooks</code> {tr('hooks.emptyBodyAfter')}
              </p>
              <pre dir="ltr" className="text-[11px] font-mono bg-surface-1 border border-default rounded p-2 mt-2 overflow-x-auto">
{`"hooks": {
  "PostToolUse": [{
    "matcher": "Edit",
    "hooks": [{ "type": "command", "command": "npm run lint" }]
  }]
}`}
              </pre>
            </div>
          )}
          {configured.length > 0 && (
            <div className="text-sm space-y-3">
              {configured.map(([event, matchers]) => (
                <section key={event}>
                  <h3 className="text-xs font-semibold text-fg-1 uppercase tracking-wide mb-1" dir="ltr">
                    {event}{' '}
                    <span className="text-fg-3 normal-case font-normal">
                      ({matchers.length} {matchers.length === 1 ? 'matcher' : 'matchers'})
                    </span>
                  </h3>
                  <div className="border border-default rounded">
                    {matchers.map((m, i) => (
                      <div
                        key={i}
                        className="px-3 py-2 border-b border-default last:border-b-0"
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="text-[11px] text-fg-2 shrink-0">matcher:</span>
                          <span
                            dir="ltr"
                            className="font-mono text-xs text-fg-1 truncate"
                          >
                            {m.matcher ?? '*'}
                          </span>
                        </div>
                        <div className="text-[11px] text-fg-2 mt-1" dir="ltr">
                          {(m.hooks ?? []).map((h, j) => (
                            <div key={j} className="truncate">
                              <span className="text-fg-3">{h.type ?? 'command'}:</span>{' '}
                              <span className="font-mono text-fg-1">
                                {h.command ?? h.prompt ?? '(no body)'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 flex items-center justify-between">
          <span className="text-[11px] text-fg-2" dir="ltr">
            {settingsPath}
          </span>
          <button
            type="button"
            onClick={() => {
               
              console.info('[glyph hooks] opening settings.json for raw edit')
              onOpenSettings(settingsPath)
            }}
            className="text-xs px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
          >
            {tr('hooks.editJson')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Create-new-agent wizard. Writes a markdown file at ~/.claude/agents/<name>.md
// with YAML frontmatter matching the canonical claude code subagent schema
// (verified 2026-05-15 against code.claude.com/docs/en/sub-agents):
//   ---
//   name: <kebab-case>          REQUIRED
//   description: <when to use>  REQUIRED
//   model: <inherit|sonnet|opus|haiku|full-id>   OPTIONAL (default: inherit)
//   tools: <comma-separated>    OPTIONAL (omitted = inherit all)
//   color: <named>              OPTIONAL
//   ---
//   <system prompt body>
//
// Subagents are loaded at session start, so claude needs to restart to pick
// up a freshly-written file. We surface that caveat in a notice after save.
interface CreateAgentModalProps {
  claudeHome: string
  onCreated: (filePath: string) => void
  onClose: () => void
}

// Subagent model + color catalogs. Functions instead of constants so the
// labels resolve through the active i18n locale each render.
function agentModelChoices(): Array<{ value: string; label: string }> {
  return [
    { value: 'inherit', label: i18n.t('modals:agentChoices.modelInherit') },
    { value: 'sonnet', label: i18n.t('modals:agentChoices.modelSonnet') },
    { value: 'opus', label: i18n.t('modals:agentChoices.modelOpus') },
    { value: 'haiku', label: i18n.t('modals:agentChoices.modelHaiku') },
  ]
}

function agentColorChoices(): Array<{ value: string; label: string }> {
  return [
    { value: '', label: i18n.t('modals:agentChoices.colorNone') },
    { value: 'red', label: i18n.t('modals:agentChoices.colorRed') },
    { value: 'blue', label: i18n.t('modals:agentChoices.colorBlue') },
    { value: 'green', label: i18n.t('modals:agentChoices.colorGreen') },
    { value: 'yellow', label: i18n.t('modals:agentChoices.colorYellow') },
    { value: 'purple', label: i18n.t('modals:agentChoices.colorPurple') },
    { value: 'orange', label: i18n.t('modals:agentChoices.colorOrange') },
    { value: 'pink', label: i18n.t('modals:agentChoices.colorPink') },
    { value: 'cyan', label: i18n.t('modals:agentChoices.colorCyan') },
  ]
}

function CreateAgentModal({ claudeHome, onCreated, onClose }: CreateAgentModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph agent-create] CreateAgentModal rendered')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [model, setModel] = useState<string>('inherit')
  const [tools, setTools] = useState('')
  const [color, setColor] = useState('')
  const [systemPrompt, setSystemPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    nameRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape' && !busy) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  // Per the docs: name uses lowercase letters and hyphens. We accept digits
  // too because filenames are commonly suffixed (e.g. reviewer-v2). Validate
  // strictly before allowing save so the file claude refuses to load can't
  // be created in the first place.
  const NAME_RE = /^[a-z0-9][a-z0-9-]*$/
  const nameValid = NAME_RE.test(name)
  const canSave = !busy && nameValid && description.trim().length > 0 && systemPrompt.trim().length > 0

  const buildFile = (): string => {
    // YAML frontmatter. Strings with special chars (colon, quote, newline)
    // would need escaping; description and tools rarely include them, but
    // we still defensively wrap description in double-quotes and escape
    // embedded double-quotes / backslashes per the YAML spec.
    const escapeYaml = (s: string) =>
      `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`
    const lines: string[] = ['---']
    lines.push(`name: ${name}`)
    lines.push(`description: ${escapeYaml(description.trim())}`)
    if (model && model !== 'inherit') {
      lines.push(`model: ${model}`)
    }
    const toolsList = tools
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    if (toolsList.length > 0) {
      lines.push(`tools: ${toolsList.join(', ')}`)
    }
    if (color) {
      lines.push(`color: ${color}`)
    }
    lines.push('---')
    lines.push('')
    lines.push(systemPrompt.trim())
    lines.push('')
    return lines.join('\n')
  }

  const handleSave = async () => {
    if (!canSave) return
    setBusy(true)
    setError(null)
    try {
      const sep = claudeHome.includes('\\') ? '\\' : '/'
      const agentsDir = `${claudeHome}${sep}agents`
      const filePath = `${agentsDir}${sep}${name}.md`
       
      console.info('[glyph agent-create] saving', { filePath })
      // Ensure parent dir exists - create_folder no-ops if already there.
      try {
        await invoke('create_folder', { path: agentsDir })
      } catch {
        // Likely "already exists" - write_file will surface real errors.
      }
      const content = buildFile()
      await invoke('write_file', { path: filePath, content })
       
      console.info('[glyph agent-create] write_file ok')
      onCreated(filePath)
    } catch (e) {
       
      console.error('[glyph agent-create] save failed:', e)
      setError(String(e))
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('createAgent.title')}
          </h2>
          <button
            onClick={onClose}
            disabled={busy}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none disabled:opacity-50"
            aria-label={tr('createAgent.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1 space-y-3">
          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">
              {tr('createAgent.nameLabel')} <span className="text-red-500">*</span>
            </span>
            <input
              ref={nameRef}
              dir="ltr"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              placeholder="code-reviewer"
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm font-mono focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
            />
            {name && !nameValid && (
              <span className="text-[11px] text-red-600 mt-1 block">
                {tr('createAgent.nameInvalid')}
              </span>
            )}
          </label>
          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">
              {tr('createAgent.descriptionLabel')} <span className="text-red-500">*</span>
              <span className="text-fg-3 mr-1">{tr('createAgent.descriptionHint')}</span>
            </span>
            <input
              dir="auto"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={busy}
              placeholder={tr('createAgent.descriptionPlaceholder')}
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs text-fg-2 block mb-1">{tr('createAgent.modelLabel')}</span>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                disabled={busy}
                className="w-full border border-strong rounded-lg px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
              >
                {agentModelChoices().map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-xs text-fg-2 block mb-1">{tr('createAgent.colorLabel')}</span>
              <select
                value={color}
                onChange={(e) => setColor(e.target.value)}
                disabled={busy}
                className="w-full border border-strong rounded-lg px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
              >
                {agentColorChoices().map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">
              {tr('createAgent.toolsLabel')}
            </span>
            <input
              dir="ltr"
              value={tools}
              onChange={(e) => setTools(e.target.value)}
              disabled={busy}
              placeholder="Read, Glob, Grep, Edit"
              className="w-full border border-strong rounded-lg px-3 py-1.5 text-sm font-mono focus:border-blue-500 focus:outline-none disabled:bg-surface-1"
            />
            <span className="text-[11px] text-fg-3 mt-1 block">
              {tr('createAgent.toolsExamples')}
            </span>
          </label>
          <label className="block">
            <span className="text-xs text-fg-2 block mb-1">
              {tr('createAgent.systemLabel')} <span className="text-red-500">*</span>
              <span className="text-fg-3 mr-1">{tr('createAgent.systemHint')}</span>
            </span>
            <textarea
              dir="auto"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              disabled={busy}
              rows={8}
              placeholder={tr('createAgent.systemPlaceholder')}
              className="w-full border border-strong rounded-lg px-3 py-2 text-sm focus:border-blue-500 focus:outline-none resize-none disabled:bg-surface-1"
            />
          </label>
          {error && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {error}
            </div>
          )}
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-start gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="text-sm px-4 py-1.5 rounded-lg border border-strong hover:bg-surface-0 disabled:opacity-50"
          >
            {tr('createAgent.cancel')}
          </button>
          <button
            onClick={handleSave}
            disabled={!canSave}
            className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-border-strong"
          >
            {busy ? tr('createAgent.saving') : tr('createAgent.save')}
          </button>
        </div>
      </div>
    </div>
  )
}

// List user-defined agents (each is a file or folder at ~/.claude/agents/).
// Path verified 2026-05-15 by Yoav: that's where claude stores agents.
// Mirrors SkillsEditorModal - list entries, click a row to open the agent's
// primary file in FileViewerModal. Also surfaces plugin + built-in agents
// (from globalInventory) as read-only rows so the user gets the full
// picture matching claude CLI's /agents Library tab.
interface AgentsEditorModalProps {
  claudeHome: string
  liveAgents?: string[]
  onOpenFile: (path: string) => void
  onCreateNew?: () => void
  onClose: () => void
}

function AgentsEditorModal({
  claudeHome,
  liveAgents,
  onOpenFile,
  onCreateNew,
  onClose,
}: AgentsEditorModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph agents-editor] AgentsEditorModal rendered', { claudeHome })
  const [agents, setAgents] = useState<FsEntry[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const sep = claudeHome.includes('\\') ? '\\' : '/'
  const agentsDir = `${claudeHome}${sep}agents`
  useEffect(() => {
     
    console.info('[glyph agents-editor] modal mounted - listing agents')
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke list_directory (for agents)', { path: agentsDir })
        const entries = await invoke<FsEntry[]>('list_directory', { path: agentsDir })
         
        console.info('[glyph backend] list_directory result (agents)', { count: entries.length })
        if (cancelled) return
        setAgents(entries)
      } catch (e) {
         
        console.error('[glyph agents-editor] list_directory failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph agents-editor] modal unmounted')
    }
  }, [agentsDir, onClose])

  const pickAgent = async (entry: FsEntry) => {
    if (!entry.is_dir) {
      // Direct file - open it.
       
      console.info('[glyph agents-editor] picked file', { path: entry.path })
      onOpenFile(entry.path)
      return
    }
    // Directory - look for the first .md inside. If none found, open
    // a notice rather than the directory itself (FileViewerModal expects
    // a file, not a folder).
    try {
       
      console.info('[glyph backend] invoke list_directory (for agent folder)', { path: entry.path })
      const inner = await invoke<FsEntry[]>('list_directory', { path: entry.path })
      const md = inner.find((e) => !e.is_dir && e.name.toLowerCase().endsWith('.md'))
      if (md) {
         
        console.info('[glyph agents-editor] picked folder, opening first .md', { path: md.path })
        onOpenFile(md.path)
      } else {
         
        console.info('[glyph agents-editor] no .md in folder, opening first file', { name: entry.name })
        const first = inner.find((e) => !e.is_dir)
        if (first) onOpenFile(first.path)
        else setLoadError(tr('agentsEditor.folderEmpty', { name: entry.name }))
      }
    } catch (e) {
       
      console.error('[glyph agents-editor] failed to list agent folder:', e)
      setLoadError(tr('agentsEditor.folderReadFail', { path: entry.path, error: String(e) }))
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('agentsEditor.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('agentsEditor.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {onCreateNew && (
            <button
              type="button"
              onClick={onCreateNew}
              className="w-full text-right flex items-center gap-3 px-3 py-2.5 mb-3 rounded-lg border-2 border-dashed border-blue-300 text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900/30 font-medium"
            >
              <span aria-hidden className="text-lg">✨</span>
              <span>{tr('agentsEditor.createNew')}</span>
            </button>
          )}
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap mb-3">
              {loadError}
            </div>
          )}
          {agents != null && agents.length > 0 && (
            <section className="mb-4">
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-1">
                {tr('agentsEditor.yoursHeader')}
              </h3>
              <div className="text-sm">
                {agents.map((a) => (
                  <button
                    key={a.path}
                    type="button"
                    onClick={() => pickAgent(a)}
                    className="w-full text-right flex items-center gap-3 px-3 py-2 rounded border border-transparent hover:bg-surface-1 hover:border-default"
                  >
                    <span aria-hidden>{a.is_dir ? '📁' : '📄'}</span>
                    <span className="font-mono text-fg-1" dir="ltr">
                      {a.name}
                    </span>
                    <span className="ml-auto text-[11px] text-fg-3" dir="ltr">
                      {a.is_dir ? 'folder' : a.name.split('.').pop() ?? ''}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {agents != null && agents.length === 0 && (
            <div className="text-sm text-fg-2 mb-3">
              {tr('agentsEditor.emptyPrefix')}
              <span dir="ltr" className="font-mono text-xs">
                {agentsDir}
              </span>
              {tr('agentsEditor.emptySuffix')}
            </div>
          )}
          {agents == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('agentsEditor.loading')}</div>
          )}
          {liveAgents && liveAgents.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-1">
                {tr('agentsEditor.liveHeader')}
              </h3>
              <p className="text-[11px] text-fg-3 mb-2">
                {tr('agentsEditor.liveHint')}
              </p>
              <div className="text-sm">
                {liveAgents.map((name) => (
                  <div
                    key={name}
                    className="flex items-center gap-3 px-3 py-1.5 rounded border-b border-default last:border-b-0"
                  >
                    <span aria-hidden>🤖</span>
                    <span className="font-mono text-fg-1" dir="ltr">
                      {name}
                    </span>
                    <span className="ml-auto text-[11px] text-fg-3" dir="ltr">
                      {name.includes(':') ? 'plugin' : 'built-in'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 text-xs text-fg-2 text-center">
          {tr('agentsEditor.footer')}
        </div>
      </div>
    </div>
  )
}

// Display the user's installed plugins (parsed from ~/.claude/plugins/
// installed_plugins.json) plus a button to reveal the plugins folder in the
// OS file manager for advanced edits. Verified 2026-05-15: plugins live at
// ~/.claude/plugins/installed_plugins.json with a JSON object map.
interface PluginsModalProps {
  claudeHome: string
  onOpenFile: (path: string) => void
  onRevealFolder: (path: string) => void
  onClose: () => void
}

function PluginsModal({ claudeHome, onOpenFile, onRevealFolder, onClose }: PluginsModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph plugin] PluginsModal rendered', { claudeHome })
  const [content, setContent] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const sep = claudeHome.includes('\\') ? '\\' : '/'
  const pluginsDir = `${claudeHome}${sep}plugins`
  const installedFile = `${pluginsDir}${sep}installed_plugins.json`
  useEffect(() => {
     
    console.info('[glyph plugin] modal mounted - reading installed_plugins.json')
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke read_file', { path: installedFile })
        const raw = await invoke<string>('read_file', { path: installedFile })
         
        console.info('[glyph backend] read_file ok', { length: raw.length })
        if (cancelled) return
        setContent(raw)
      } catch (e) {
         
        console.error('[glyph plugin] read_file failed:', e)
        if (cancelled) return
        setLoadError(String(e))
      }
    })()
    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph plugin] modal unmounted')
    }
  }, [installedFile, onClose])

  // Try to parse the file as a JSON map → list rows. Fall back to raw text
  // if the schema isn't an object (defensive - Anthropic may evolve it).
  let parsed: Record<string, unknown> | null = null
  let parseErr: string | null = null
  if (content) {
    try {
      const obj = JSON.parse(content)
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>
      } else {
        parseErr = 'installed_plugins.json is not an object'
      }
    } catch (e) {
      parseErr = `JSON parse failed: ${String(e)}`
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('plugins.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('plugins.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {loadError && (
            <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2 text-sm whitespace-pre-wrap">
              {loadError}
            </div>
          )}
          {content == null && !loadError && (
            <div className="text-sm text-fg-2">{tr('plugins.loading')}</div>
          )}
          {parseErr && (
            <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2 text-xs whitespace-pre-wrap mb-3">
              {parseErr}
            </div>
          )}
          {parsed && Object.keys(parsed).length === 0 && (
            <div className="text-sm text-fg-2">
              {tr('plugins.empty')}
            </div>
          )}
          {parsed && Object.keys(parsed).length > 0 && (
            <div className="text-sm">
              {Object.entries(parsed).map(([name, info]) => (
                <div
                  key={name}
                  className="flex items-center gap-3 px-3 py-2 rounded border-b border-default last:border-b-0"
                >
                  <span aria-hidden>🧩</span>
                  <span className="font-mono text-fg-1" dir="ltr">
                    {name}
                  </span>
                  <span className="ml-auto text-[11px] text-fg-3 font-mono" dir="ltr">
                    {typeof info === 'object' && info !== null
                      ? `${Object.keys(info as Record<string, unknown>).length} fields`
                      : String(info)}
                  </span>
                </div>
              ))}
            </div>
          )}
          {content && !parsed && !parseErr && (
            <pre dir="ltr" className="text-[11px] font-mono whitespace-pre-wrap text-fg-1">
              {content}
            </pre>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 flex items-center justify-between">
          <span className="text-xs text-fg-2" dir="ltr">
            {installedFile}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                 
                console.info('[glyph plugin] reveal folder', { path: pluginsDir })
                onRevealFolder(pluginsDir)
              }}
              className="text-xs px-3 py-1 rounded border border-strong hover:bg-surface-2"
            >
              {tr('plugins.openFolder')}
            </button>
            <button
              type="button"
              onClick={() => {
                 
                console.info('[glyph plugin] open installed_plugins.json', { path: installedFile })
                onOpenFile(installedFile)
              }}
              className="text-xs px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
            >
              {tr('plugins.editJson')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// Resume an archived session via /resume (Option C - Glyph-native session
// archive). Lists `archivedSessions` sorted by `archivedAt` descending.
// Picking a row creates a NEW tab pre-seeded with the archived session's
// claudeSessionId + message history (visual continuity) - the next
// outgoing message uses --resume <id> exactly like an open tab.
//
// Option A (read claude's native session files) is deferred - see the
// /resume Option A reminder memory.
interface ClaudeSessionMeta {
  sessionId: string | null
  cwd: string | null
  startedAt: number | null
  pid: number | null
  version: string | null
  kind: string | null
  entrypoint: string | null
  sourcePath: string
}

// M3: shape returned by glyph_list_claude_project_sessions /
// glyph_list_all_claude_project_sessions. Reads `~/.claude/projects/<encoded-cwd>/*.jsonl`
// - the conversation logs Claude Code writes. Distinct from
// ClaudeSessionMeta above which comes from `~/.claude/sessions/*.json`
// (the session-info index used by the existing ResumePickerModal).
interface ClaudeProjectSessionMeta {
  sessionId: string
  projectDir: string
  filePath: string
  title: string
  firstTimestamp: string | null
  lastModified: number
  // Lowercased concatenation of all user+assistant text content found
  // in the file's head window, capped server-side (~16 KB). Used by
  // the right-sidebar search to match body content, not just titles.
  // Misses content past the head window for very long conversations;
  // the council's full-text concerns are addressed by the cap + the
  // one-time build on sidebar open.
  searchPreview: string
}

interface ResumePickerModalProps {
  archived: Session[]
  onResume: (entry: Session) => void
  onResumeClaude: (entry: ClaudeSessionMeta) => void
  onForget: (uid: string) => void
  onClose: () => void
}

function ResumePickerModal({
  archived,
  onResume,
  onResumeClaude,
  onForget,
  onClose,
}: ResumePickerModalProps) {
  const { t: tr } = useTranslation('modals')

  console.info('[glyph resume] ResumePickerModal rendered', { count: archived.length })
  // Option A: claude-native sessions read from ~/.claude/sessions/. Loaded
  // lazily so the modal opens instantly with the Glyph archive (Option C)
  // while the disk scan resolves in the background.
  const [claudeSessions, setClaudeSessions] = useState<ClaudeSessionMeta[] | null>(null)
  const [claudeLoadError, setClaudeLoadError] = useState<string | null>(null)
  useEffect(() => {
     
    console.info('[glyph resume] modal mounted - fetching claude-native sessions')
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph backend] invoke glyph_list_claude_sessions')
        const list = await invoke<ClaudeSessionMeta[]>('glyph_list_claude_sessions')
         
        console.info('[glyph backend] glyph_list_claude_sessions result', { count: list.length })
        if (cancelled) return
        setClaudeSessions(list)
      } catch (e) {
         
        console.error('[glyph resume] glyph_list_claude_sessions failed:', e)
        if (cancelled) return
        setClaudeLoadError(String(e))
      }
    })()
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph resume] modal unmounted')
    }
  }, [onClose])

  // De-dupe: any claude-native session that's already in the Glyph archive
  // (matched by sessionId) is excluded from the bottom section - picking
  // Glyph-archive is strictly more useful (it has full message history)
  // so we drop the duplicate rather than show both.
  const archivedSessionIds = new Set(
    archived.map((a) => a.claudeSessionId).filter((id): id is string => !!id)
  )
  const claudeOnly = (claudeSessions ?? []).filter(
    (s) => s.sessionId && !archivedSessionIds.has(s.sessionId)
  )

  // Sort by recency. archivedAt is set at archive time so most-recently-
  // closed surfaces first; fall back to the title for the unlikely case
  // of a missing timestamp on a legacy archive entry.
  const sorted = [...archived].sort(
    (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
  )

  // Pull the first user message for a preview line. Skip empties (some
  // sessions start with a /clear or system notice).
  const previewOf = (s: Session): string => {
    const firstUser = s.messages.find(
      (m) => m.role === 'user' && m.text.trim().length > 0
    )
    return firstUser?.text.trim().slice(0, 120) ?? tr('resume.previewEmpty')
  }

  const formatArchivedAt = (ts: number | undefined): string =>
    formatHebrewDate(ts ?? null)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-2xl w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('resume.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('resume.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3 overflow-y-auto flex-1">
          {sorted.length === 0 && claudeOnly.length === 0 && (
            <div className="text-sm text-fg-2 py-6 text-center">
              <p>{tr('resume.emptyTitle')}</p>
              <p className="text-xs mt-2">
                {tr('resume.emptyHint')}
              </p>
              {claudeLoadError && (
                <p className="text-xs mt-3 text-red-600">
                  {tr('resume.loadClaudeError')} <span dir="ltr">{claudeLoadError}</span>
                </p>
              )}
            </div>
          )}
          {sorted.length > 0 && (
            <>
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-2">
                {tr('resume.glyphArchiveHeader')}
              </h3>
              <div className="text-sm">
                {sorted.map((entry) => (
                <div
                  key={entry.uid}
                  className="border border-default rounded-lg mb-2 hover:bg-surface-1"
                >
                  <button
                    type="button"
                    onClick={() => {
                       
                      console.info('[glyph resume] pick', {
                        uid: entry.uid,
                        claudeSessionId: entry.claudeSessionId,
                        messages: entry.messages.length,
                      })
                      onResume(entry)
                    }}
                    className="w-full text-right p-3"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span
                        className="font-medium text-fg-1 truncate"
                        dir="auto"
                      >
                        {entry.title}
                      </span>
                      <span
                        dir="ltr"
                        className="text-[11px] text-fg-3 font-mono shrink-0"
                      >
                        {formatArchivedAt(entry.archivedAt)}
                      </span>
                    </div>
                    <div
                      className="text-xs text-fg-2 mt-1 truncate"
                      dir="auto"
                    >
                      {previewOf(entry)}
                    </div>
                    <div className="text-[11px] text-fg-3 mt-1 flex items-center gap-3" dir="ltr">
                      <span>{entry.messages.length} msg</span>
                      <span>·</span>
                      <span>{entry.model}</span>
                      <span>·</span>
                      <span>${entry.totalCost.toFixed(4)}</span>
                      {entry.claudeSessionId && (
                        <>
                          <span>·</span>
                          <span className="font-mono">
                            {entry.claudeSessionId.slice(0, 8)}
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                  <div className="px-3 pb-2 flex justify-start">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                         
                        console.info('[glyph resume] forget', { uid: entry.uid })
                        onForget(entry.uid)
                      }}
                      className="text-[11px] text-fg-3 hover:text-red-600"
                    >
                      {tr('resume.forget')}
                    </button>
                  </div>
                </div>
              ))}
              </div>
            </>
          )}
          {claudeOnly.length > 0 && (
            <div className={sorted.length > 0 ? 'mt-5' : ''}>
              <h3 className="text-xs font-semibold text-fg-2 uppercase tracking-wide mb-2">
                {tr('resume.claudeNativeHeader')}
              </h3>
              <p className="text-[11px] text-fg-3 mb-2">
                {tr('resume.claudeNativeHint')}
              </p>
              <div className="text-sm">
                {claudeOnly.map((entry) => (
                  <button
                    key={entry.sourcePath}
                    type="button"
                    onClick={() => {
                       
                      console.info('[glyph resume] pick (claude-native)', {
                        sessionId: entry.sessionId,
                        cwd: entry.cwd,
                        kind: entry.kind,
                      })
                      onResumeClaude(entry)
                    }}
                    className="w-full text-right border border-default rounded-lg mb-2 p-3 hover:bg-surface-1 hover:border-strong"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span
                        dir="ltr"
                        className="font-mono text-xs text-fg-1 truncate"
                      >
                        {entry.cwd ?? '(unknown workspace)'}
                      </span>
                      <span
                        dir="ltr"
                        className="text-[11px] text-fg-3 font-mono shrink-0"
                      >
                        {formatHebrewDate(entry.startedAt ?? null)}
                      </span>
                    </div>
                    <div className="text-[11px] text-fg-3 mt-1 flex items-center gap-3" dir="ltr">
                      <span className="font-mono">
                        {entry.sessionId?.slice(0, 8) ?? '-'}
                      </span>
                      {entry.kind && (
                        <>
                          <span>·</span>
                          <span>{entry.kind}</span>
                        </>
                      )}
                      {entry.entrypoint && (
                        <>
                          <span>·</span>
                          <span>{entry.entrypoint}</span>
                        </>
                      )}
                      {entry.version && (
                        <>
                          <span>·</span>
                          <span>v{entry.version}</span>
                        </>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
          {claudeSessions == null && !claudeLoadError && sorted.length > 0 && (
            <div className="text-xs text-fg-3 mt-3 text-center">{tr('resume.claudeNativeLoading')}</div>
          )}
        </div>
        <div className="px-6 py-2 border-t border-default bg-surface-1 text-xs text-fg-2 text-center">
          {tr('resume.footer')}
        </div>
      </div>
    </div>
  )
}

// Glyph-native /statusline: toggles for each segment of Glyph's status bar.
// The CLI's /statusline edits a shell-prompt-style format string for its
// terminal renderer; in a WebView that's pointless, so the Glyph-side
// equivalent is "what shows up on the top bar." Persists into GlyphSettings.
interface StatuslineModalProps {
  current: StatusBarConfig
  onChange: (next: StatusBarConfig) => void
  onClose: () => void
}

function StatuslineModal({ current, onChange, onClose }: StatuslineModalProps) {
  const { t: tr } = useTranslation(['chrome', 'modals'])
   
  console.info('[glyph statusline] StatuslineModal rendered', current)
  useEffect(() => {
     
    console.info('[glyph statusline] modal mounted')
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph statusline] modal unmounted')
    }
  }, [onClose])

  // Toggling a field calls onChange with the full next config - the App
  // updater handles persistence in one place (no per-toggle invoke).
  const toggle = (key: keyof StatusBarConfig) => {
    const next = { ...current, [key]: !current[key] }
     
    console.info('[glyph statusline] toggle', { key, from: current[key], to: next[key] })
    onChange(next)
  }

  const rows: Array<{ key: keyof StatusBarConfig; label: string; sample: string }> = [
    { key: 'showGitBranch', label: tr('statusBar.showGitBranch'), sample: '⎇ main' },
    { key: 'showContext', label: tr('statusBar.showContext'), sample: 'ctx ▰▰▰▱ 42%' },
    { key: 'showRateLimits', label: tr('statusBar.showRateLimits'), sample: '5h 42% · 7d 15%' },
    { key: 'showModel', label: tr('statusBar.showModel'), sample: 'opus' },
    { key: 'showTokens', label: tr('statusBar.showTokens'), sample: '12.4k tok' },
    { key: 'showCost', label: tr('statusBar.showCost'), sample: '$0.0143' },
    { key: 'showState', label: tr('statusBar.showState'), sample: 'idle / streaming' },
  ]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-lg w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('statusBar.title')}
          </h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('statusBar.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-3">
          <p className="text-xs text-fg-2 mb-3">
            {tr('statusBar.intro')}
          </p>
          <div className="text-sm">
            {rows.map((row) => (
              <label
                key={row.key}
                className="flex items-center gap-3 py-2 border-b border-default last:border-b-0 cursor-pointer hover:bg-surface-1 px-2 -mx-2 rounded"
              >
                <input
                  type="checkbox"
                  checked={current[row.key]}
                  onChange={() => toggle(row.key)}
                  className="w-4 h-4"
                />
                <span className="flex-1 text-fg-1">{row.label}</span>
                <span
                  dir="ltr"
                  className="font-mono text-xs text-fg-3 shrink-0"
                >
                  {row.sample}
                </span>
              </label>
            ))}
          </div>
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-end">
          <button
            onClick={onClose}
            className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
          >
            {tr('modals:statusline.closeText')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Generic single-select modal used for /model, /effort, /permissions. Mirrors
// the inline pickers Claude Code's REPL opens for those slash commands.
// Keyboard: ↑/↓ navigate, Enter selects, Esc closes. Click also selects.
interface QuickPickOption {
  value: string
  label: string
  description?: string
}
interface QuickPickerProps {
  title: string
  options: QuickPickOption[]
  current: string
  onSelect: (value: string) => void
  onClose: () => void
}
function QuickPicker({ title, options, current, onSelect, onClose }: QuickPickerProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph picker] QuickPicker rendered', { title, optionsCount: options.length, current })
  const initialIdx = Math.max(
    0,
    options.findIndex((o) => o.value === current)
  )
  const [idx, setIdx] = useState(initialIdx)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ignore keydowns whose default action was already prevented before we
      // got here. This blocks the very Enter that OPENED us: React commits
      // our mount + effects synchronously inside the same native event, so
      // the opener (composer's Enter, always preventDefault'd) is still
      // bubbling toward `window` when our listener gets attached - without
      // this guard it would immediately fire onSelect on the default option
      // and close the picker in one tick. Subsequent Enters/Escapes pressed
      // while the picker is open are fresh events with defaultPrevented=false,
      // so they reach the dispatch below as intended.
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setIdx((i) => Math.min(options.length - 1, i + 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setIdx((i) => Math.max(0, i - 1))
      } else if (e.key === 'Enter') {
        e.preventDefault()
        const opt = options[idx]
        if (opt) onSelect(opt.value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [idx, options, onSelect, onClose])
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-3 border-b border-default flex items-center justify-between">
          <h2 className="text-base font-semibold text-fg-1">{title}</h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-xl leading-none"
            aria-label={tr('quickPicker.closeAria')}
          >
            ×
          </button>
        </div>
        <div role="listbox" className="max-h-[60vh] overflow-y-auto py-1">
          {options.map((opt, i) => {
            const isCurrent = opt.value === current
            const isFocused = i === idx
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isFocused}
                onMouseEnter={() => setIdx(i)}
                onClick={() => onSelect(opt.value)}
                className={`w-full text-right px-4 py-2 text-sm flex items-center gap-3 ${
                  isFocused ? 'bg-blue-50 dark:bg-blue-900/40' : 'hover:bg-surface-1'
                }`}
              >
                <span className="flex-1">
                  <span className="font-medium text-fg-1">{opt.label}</span>
                  {opt.description && (
                    <span className="block text-[11px] text-fg-2 mt-0.5">
                      {opt.description}
                    </span>
                  )}
                </span>
                {isCurrent && (
                  <span className="text-emerald-600 text-xs font-semibold shrink-0">
                    {tr('quickPicker.currentBadge')}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// Glyph-side system notice rendered inline in the chat. Used to surface
// commands that Glyph intercepted locally (e.g. /agents) without sending the
// prompt to claude - claude's --print mode would otherwise reply "isn't
// available in this environment" which is noisy and confusing.
function NoticeBubble({
  message,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  // Per-line direction detection. A single `dir="auto"` on the whole text
  // block forces ONE direction (LTR or RTL) based on the first strong
  // character; everything else in the block flows the same way, which is
  // wrong for the mixed-language structured notices Glyph emits (e.g.
  // /mcp lists Hebrew labels next to English file paths and JSON snippets).
  // Splitting on \n and giving each line its own dir lets bullets, paths,
  // and code fragments align LTR while the Hebrew narrative around them
  // flows RTL - same logic message bubbles already use via detectDir().
  const lines = message.text.split('\n')
  const textMatches = matchesForField(findHighlights, 'notice')
  const noticeActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'notice'
      ? findActiveMatch.localIndex
      : null
  // Pre-compute per-line offsets so the render body stays pure — the
  // React Compiler flags `let offset = 0` mutated inside .map().
  const lineOffsets: number[] = []
  for (let i = 0, acc = 0; i < lines.length; i++) {
    lineOffsets.push(acc)
    acc += lines[i].length + 1
  }
  return (
    <div dir="rtl" className="flex justify-center">
      <div className="max-w-2xl w-full rounded-xl bg-surface-2 border border-default px-4 py-2.5 text-[13px] leading-relaxed text-fg-1">
        <div className="flex items-start gap-2">
          <span className="text-fg-3 select-none shrink-0" aria-hidden>
            ℹ
          </span>
          <div className="flex-1 min-w-0">
            {lines.map((line, i) => {
              const lineOffset = lineOffsets[i]
              return (
                <div
                  key={i}
                  dir={detectDir(line)}
                  className="whitespace-pre-wrap break-words"
                  style={{ minHeight: '1em' }}
                >
                  <HighlightedText
                    text={line}
                    matches={textMatches}
                    activeLocalIndex={noticeActiveLocalIndex}
                    messageId={message.id}
                    field="notice"
                    lineOffset={lineOffset}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

// Pattern B reference: a "result card" that renders the output of a local
// system call (here, `git diff`) inline in the chat, with the same visual
// affordances claude's own tool-result bubbles get. Lines are colour-coded
// - `+` green, `-` red, `@@` hunk markers blue, file-header lines bold -
// without re-implementing a full diff parser. Future Pattern B commands
// (e.g. `git log`, `git status`) can reuse the same structure: invoke a
// Rust system-call command, push a message with `role: 'diff'` (or a new
// equivalent role), render with a thin component like this one.
function DiffBubble({
  message,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  const { t: tr } = useTranslation('chat')
  const diff = message.diff
  if (!diff) {
    return (
      <NoticeBubble
        message={message}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  }
  const commandMatches = matchesForField(findHighlights, 'diff.command')
  const outputMatches = matchesForField(findHighlights, 'diff.output')
  const commandActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'diff.command'
      ? findActiveMatch.localIndex
      : null
  const outputActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'diff.output'
      ? findActiveMatch.localIndex
      : null
  const output = diff.output.trim()
  const lines = output ? output.split('\n') : []
  // The displayed body is split by \n and rendered line-by-line. We use
  // the ORIGINAL (non-trimmed) diff.output as the offset baseline so the
  // engine match indices (which are computed against the same text the
  // engine saw - see buildBlocks for 'diff.output') line up. trim() at
  // the start can shift indices; account for it.
  const leadingTrim = diff.output.length - diff.output.trimStart().length
  const classifyLine = (line: string): { className: string; label: string } => {
    if (line.startsWith('diff --git ') || line.startsWith('index ')) {
      return { className: 'text-fg-2 font-semibold', label: 'header' }
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      return { className: 'text-fg-1 font-semibold', label: 'filename' }
    }
    if (line.startsWith('@@')) {
      return { className: 'text-blue-600 bg-blue-50', label: 'hunk' }
    }
    if (line.startsWith('+')) {
      return { className: 'text-green-700 bg-green-50', label: 'add' }
    }
    if (line.startsWith('-')) {
      return { className: 'text-red-700 bg-red-50', label: 'remove' }
    }
    return { className: 'text-fg-1', label: 'context' }
  }
  // Truncate excessively long diffs to keep the bubble usable; full content
  // is preserved in message.diff.output for copy-to-clipboard.
  const MAX_LINES = 800
  const truncated = lines.length > MAX_LINES
  const shown = truncated ? lines.slice(0, MAX_LINES) : lines
  const copy = () => {
    void navigator.clipboard.writeText(diff.output)
  }
  return (
    <div dir="ltr" className="flex justify-center">
      <div className="max-w-3xl w-full rounded-xl border border-default bg-surface-0 overflow-hidden">
        <div
          dir="rtl"
          className="px-3 py-2 border-b border-default bg-surface-1 flex items-center justify-between text-xs"
        >
          <span className="font-mono text-fg-2" dir="ltr">
            ${' '}
            <HighlightedText
              text={diff.command}
              matches={commandMatches}
              activeLocalIndex={commandActiveLocalIndex}
              messageId={message.id}
              field="diff.command"
            />
          </span>
          <div className="flex items-center gap-2">
            {diff.exitCode !== 0 && (
              <span className="text-red-600">exit {diff.exitCode}</span>
            )}
            {lines.length === 0 && diff.exitCode === 0 && (
              <span className="text-emerald-600">{tr('diff.noChanges')}</span>
            )}
            <button
              onClick={copy}
              className="text-fg-2 hover:text-fg-1 text-xs px-2 py-0.5 rounded border border-default bg-surface-0 hover:bg-surface-1"
              title={tr('diff.copyAllTitle')}
            >
              {tr('diff.copyAll')}
            </button>
          </div>
        </div>
        {lines.length > 0 ? (
          <pre
            dir="ltr"
            className="m-0 overflow-x-auto text-[12px] leading-[1.45] font-mono"
          >
            {(() => {
              let bodyOffset = leadingTrim
              return shown.map((line, i) => {
                const { className } = classifyLine(line)
                const lineOffset = bodyOffset
                bodyOffset += line.length + 1
                return (
                  <div key={i} className={`px-3 ${className} whitespace-pre`}>
                    {line ? (
                      <HighlightedText
                        text={line}
                        matches={outputMatches}
                        activeLocalIndex={outputActiveLocalIndex}
                        messageId={message.id}
                        field="diff.output"
                        lineOffset={lineOffset}
                      />
                    ) : (
                      ' '
                    )}
                  </div>
                )
              })
            })()}
            {truncated && (
              <div className="px-3 py-2 text-fg-2 italic">
                {tr('diff.truncatedNote', { count: lines.length - MAX_LINES })}
              </div>
            )}
          </pre>
        ) : (
          <div className="px-4 py-3 text-sm text-fg-2" dir="rtl">
            {diff.exitCode === 0
              ? tr('diff.emptyClean')
              : tr('diff.emptyFailed')}
          </div>
        )}
      </div>
    </div>
  )
}

// Pattern B result card for `!`-prefix shell executions. Mirrors DiffBubble's
// layout (LTR monospace body, RTL header with command + exit code + copy
// button) so the chat stays visually coherent. The header carries the one
// piece DiffBubble doesn't need: a "send to Claude" checkbox bound to
// `shell.includeInPrompt`. The bubble itself stays in the transcript
// regardless of that flag; only the next outgoing prompt is affected.
//
// Once fireSend prepends this entry onto a prompt it sets `consumedAt` and
// the checkbox becomes a static "✓ נשלח לקלוד" label - re-toggling after
// consumption would silently re-send the output on a later turn, which is
// unexpected and burns context.
function ShellBubble({
  message,
  onTogglePrompt,
  findHighlights,
  findActiveMatch,
}: {
  message: ChatMessage
  onTogglePrompt?: (messageId: string) => void
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
}) {
  const { t: tr } = useTranslation('chat')
  const shell = message.shell
  if (!shell) {
    return (
      <NoticeBubble
        message={message}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  }
  const cmdMatches = matchesForField(findHighlights, 'shell.command')
  const stdoutMatches = matchesForField(findHighlights, 'shell.stdout')
  const stderrMatches = matchesForField(findHighlights, 'shell.stderr')
  const cmdActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'shell.command'
      ? findActiveMatch.localIndex
      : null
  const stdoutActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'shell.stdout'
      ? findActiveMatch.localIndex
      : null
  const stderrActiveLocalIndex =
    findActiveMatch &&
    findActiveMatch.messageId === message.id &&
    findActiveMatch.field === 'shell.stderr'
      ? findActiveMatch.localIndex
      : null
  const hasStdout = shell.stdout.trim().length > 0
  const hasStderr = shell.stderr.trim().length > 0
  const consumed = shell.consumedAt != null
  // Truncate per-bubble display to keep long outputs scrollable but not
  // page-eating. Full output stays in `shell.stdout` / `shell.stderr` for
  // the copy button and for the prepend-to-prompt path.
  const MAX_LINES = 800
  const truncatedDisplay = (text: string): { shown: string[]; cut: number } => {
    if (!text) return { shown: [], cut: 0 }
    const all = text.split('\n')
    if (all.length <= MAX_LINES) return { shown: all, cut: 0 }
    return { shown: all.slice(0, MAX_LINES), cut: all.length - MAX_LINES }
  }
  const outDisplay = truncatedDisplay(shell.stdout)
  const errDisplay = truncatedDisplay(shell.stderr)
  const copy = () => {
    const blob = [
      `$ ${shell.command}`,
      hasStdout ? shell.stdout : '',
      hasStderr ? `(stderr)\n${shell.stderr}` : '',
      `(exit ${shell.exitCode}${shell.timedOut ? ', timed out' : ''})`,
    ]
      .filter(Boolean)
      .join('\n\n')
    void navigator.clipboard.writeText(blob)
     
    console.info('[glyph shell] copy', { id: message.id, bytes: blob.length })
  }
  const durationLabel =
    shell.durationMs < 1000
      ? `${shell.durationMs} ms`
      : `${(shell.durationMs / 1000).toFixed(2)} s`
  return (
    <div dir="ltr" className="flex justify-center">
      <div className="max-w-3xl w-full rounded-xl border border-default bg-surface-0 overflow-hidden">
        <div
          dir="rtl"
          className="px-3 py-2 border-b border-default bg-surface-1 flex items-center justify-between gap-3 text-xs"
        >
          <span
            className="font-mono text-fg-1 truncate min-w-0"
            dir="ltr"
            title={shell.command}
          >
            ${' '}
            <HighlightedText
              text={shell.command}
              matches={cmdMatches}
              activeLocalIndex={cmdActiveLocalIndex}
              messageId={message.id}
              field="shell.command"
            />
          </span>
          <div className="flex items-center gap-3 shrink-0">
            {/* dir="ltr" on every numeric/Latin status label so the BiDi
                algorithm doesn't reorder them inside the RTL header. Without
                this, "15 ms" rendered as "ms 15" because EN-then-L in an RTL
                paragraph gets visually flipped. Locking the embedding to LTR
                keeps the source order. */}
            <span dir="ltr" className="text-fg-3 font-mono">
              {durationLabel}
            </span>
            {shell.timedOut ? (
              <span dir="ltr" className="text-amber-600 font-mono">
                timeout
              </span>
            ) : shell.exitCode === 0 ? (
              <span dir="ltr" className="text-emerald-600 font-mono">
                exit 0
              </span>
            ) : (
              <span dir="ltr" className="text-red-600 font-mono">
                exit {shell.exitCode}
              </span>
            )}
            {consumed ? (
              <span
                className="text-emerald-600 text-[11px]"
                title={tr('shell.sentToClaudeTitle', { time: new Date(shell.consumedAt!).toLocaleTimeString() })}
              >
                {tr('shell.sentToClaude')}
              </span>
            ) : (
              <label className="flex items-center gap-1 text-fg-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="w-3 h-3 cursor-pointer"
                  checked={shell.includeInPrompt}
                  onChange={() => onTogglePrompt?.(message.id)}
                />
                <span>{tr('shell.sendToClaude')}</span>
              </label>
            )}
            <button
              onClick={copy}
              className="text-fg-2 hover:text-fg-1 text-xs px-2 py-0.5 rounded border border-default bg-surface-0 hover:bg-surface-1"
              title={tr('shell.copyAllTitle')}
            >
              {tr('shell.copyAll')}
            </button>
          </div>
        </div>
        {hasStdout || hasStderr ? (
          <pre
            dir="ltr"
            className="m-0 overflow-x-auto text-[12px] leading-[1.45] font-mono"
          >
            {hasStdout &&
              (() => {
                let stdoutOffset = 0
                return outDisplay.shown.map((line, i) => {
                  const lineOffset = stdoutOffset
                  stdoutOffset += line.length + 1
                  return (
                    <div
                      key={`o${i}`}
                      className="px-3 text-fg-1 whitespace-pre"
                    >
                      {line ? (
                        <HighlightedText
                          text={line}
                          matches={stdoutMatches}
                          activeLocalIndex={stdoutActiveLocalIndex}
                          messageId={message.id}
                          field="shell.stdout"
                          lineOffset={lineOffset}
                        />
                      ) : (
                        ' '
                      )}
                    </div>
                  )
                })
              })()}
            {hasStdout && outDisplay.cut > 0 && (
              <div className="px-3 py-1 text-fg-2 italic">
                {tr('shell.truncatedNote', { count: outDisplay.cut })}
              </div>
            )}
            {hasStderr && hasStdout && (
              <div className="px-3 py-1 text-fg-3 border-t border-default">
                ─ stderr ─
              </div>
            )}
            {hasStderr &&
              (() => {
                let stderrOffset = 0
                return errDisplay.shown.map((line, i) => {
                  const lineOffset = stderrOffset
                  stderrOffset += line.length + 1
                  return (
                    <div
                      key={`e${i}`}
                      className="px-3 text-red-700 bg-red-50 whitespace-pre"
                    >
                      {line ? (
                        <HighlightedText
                          text={line}
                          matches={stderrMatches}
                          activeLocalIndex={stderrActiveLocalIndex}
                          messageId={message.id}
                          field="shell.stderr"
                          lineOffset={lineOffset}
                        />
                      ) : (
                        ' '
                      )}
                    </div>
                  )
                })
              })()}
            {hasStderr && errDisplay.cut > 0 && (
              <div className="px-3 py-1 text-red-400 italic bg-red-50">
                … ({errDisplay.cut} stderr lines truncated)
              </div>
            )}
            {(shell.truncatedStdout || shell.truncatedStderr) && (
              <div className="px-3 py-2 text-fg-2 italic border-t border-default">
                {tr('shell.backendTruncated')}
              </div>
            )}
          </pre>
        ) : (
          <div className="px-4 py-3 text-sm text-fg-2" dir="rtl">
            {shell.exitCode === 0
              ? tr('shell.emptyClean')
              : tr('shell.emptyExit', { code: shell.exitCode })}
          </div>
        )}
      </div>
    </div>
  )
}

function ChatBubble({
  message,
  sessionUid,
  onPendingAction,
  onShellTogglePrompt,
  findHighlights,
  findActiveMatch,
  findRegex,
  findOpts,
}: {
  message: ChatMessage
  // Phase 1 (harness coverage v0.1): the session uid is required so interactive
  // tool bubbles (AskUserQuestion, ExitPlanMode, …) can post a tool_result back
  // via invoke('send_tool_result', { session_uid, tool_use_id, content }).
  // Non-interactive bubbles ignore it.
  sessionUid: string
  onPendingAction?: (action: 'fire' | 'cancel') => void
  onShellTogglePrompt?: (messageId: string) => void
  // In-session find - engine matches scoped to this message, the
  // currently-active match (or null when it lives in another bubble),
  // and the compiled regex + opts that the markdown rehype plugin uses
  // to highlight text nodes inside AssistantBubble's rendered markdown.
  findHighlights?: FindMatch[]
  findActiveMatch?: FindMatch | null
  findRegex?: RegExp | null
  findOpts?: FindOpts
}) {
  if (message.role === 'thinking')
    return (
      <ThinkingBubble
        message={message}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  if (message.role === 'tool')
    return (
      <ToolBubble
        message={message}
        sessionUid={sessionUid}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  if (message.role === 'notice')
    return (
      <NoticeBubble
        message={message}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  if (message.role === 'diff')
    return (
      <DiffBubble
        message={message}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  if (message.role === 'shell')
    return (
      <ShellBubble
        message={message}
        onTogglePrompt={onShellTogglePrompt}
        findHighlights={findHighlights}
        findActiveMatch={findActiveMatch}
      />
    )
  return message.role === 'user' ? (
    <UserBubble
      message={message}
      onPendingAction={onPendingAction}
      findHighlights={findHighlights}
      findActiveMatch={findActiveMatch}
    />
  ) : (
    <AssistantBubble
      message={message}
      findRegex={findRegex}
      findOpts={findOpts}
      findActiveMatch={findActiveMatch}
    />
  )
}

interface TabStripProps {
  sessions: Session[]
  activeUid: string
  renamingUid: string | null
  onSelect: (uid: string) => void
  onNew: () => void
  onClose: (uid: string) => void
  onContextMenu: (uid: string, e: React.MouseEvent) => void
  onStartRename: (uid: string) => void
  onCommitRename: (uid: string, newTitle: string) => void
  onCancelRename: () => void
  onDragOut: (uid: string, screenPos: { x: number; y: number }) => void
  onReorder: (sourceUid: string, targetUid: string) => void
  // Phase 0.5 PR4: accountId -> color map for the per-tab indicator
  // (3px top stripe + 6px dot before the title). Both visuals key off
  // the SAME entry in this map so they can never disagree — the plan
  // explicitly called out "stripe and dot must never read different
  // colors" as a UX requirement. Empty map = no indicator (single-
  // account or pre-load), tab renders as v0.3.
  accountColorById: Record<string, string>
}

function TabStrip({
  sessions,
  activeUid,
  renamingUid,
  onSelect,
  onNew,
  onClose,
  onContextMenu,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onDragOut,
  onReorder,
  accountColorById,
}: TabStripProps) {
  const { t: tr } = useTranslation(['chrome', 'modals'])
  // Chrome-style tab tear-off:
  //   1. dragstart starts a cursor-position poll (dragOutDetect.ts).
  //   2. The instant the OS cursor leaves the source window's desktop
  //      rect, the poll fires the pop-out — spawning a new Glyph
  //      window at the cursor position. WebView2's document-level
  //      `dragleave` would be the natural trigger but stopped firing
  //      at the window boundary, so the poll is the replacement.
  //   3. Rust's spawn handler starts a follow-cursor loop that calls
  //      set_position at ~60Hz until GetAsyncKeyState reports the
  //      left mouse button has been released. The window tracks the
  //      cursor until the user lets go.
  //   4. dragend is a backstop: if the poll missed the boundary
  //      crossing (cursor moved faster than one tick), the dragend
  //      handler checks `cursorOutsideViewport(e)` and fires the
  //      pop-out from there.
  //
  // Refs:
  //   - draggingTabUidRef: also read by in-strip reorder handlers
  //     (onDragOver / onDragEnter / onDrop on neighbour tabs) — must
  //     stay accurate across the whole drag.
  //   - draggingScreenPosRef: last-seen cursor coords; the dragend
  //     fallback uses it as a spawn position if dragend's own
  //     screenX/Y read as 0,0 (some WebView builds do this).
  //   - dragPollStopRef: stop-fn for the cursor poll. dragend MUST
  //     invoke it to guarantee the poll dies even when the dragend
  //     fallback (rather than the poll itself) fired the pop-out.
  const draggingTabUidRef = useRef<string | null>(null)
  const draggingScreenPosRef = useRef<{ x: number; y: number } | null>(null)
  const dragPollStopRef = useRef<(() => void) | null>(null)
  // Highlights the tab the user is currently hovering during a drag.
  // Cleared on drop and dragend. Purely visual - the actual reorder
  // decision happens on drop.
  const [dropTargetUid, setDropTargetUid] = useState<string | null>(null)
  // Hold the latest onDragOut prop in a ref so the document-level
  // listeners (installed once in the mount effect below) always see the
  // current closure - otherwise we'd re-bind listeners on every render.
  const onDragOutRef = useRef(onDragOut)
  useEffect(() => {
    onDragOutRef.current = onDragOut
  })
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      // Capture latest cursor coords during the drag - used as a fallback
      // by the dragend handler if dragend's own screenX/Y read as 0,0
      // in this WebView build.
      if (draggingTabUidRef.current && (e.screenX || e.screenY)) {
        draggingScreenPosRef.current = { x: e.screenX, y: e.screenY }
      }
    }
    document.addEventListener('dragover', onDragOver)
    return () => {
      document.removeEventListener('dragover', onDragOver)
    }
  }, [])

  return (
    <div
      dir="rtl"
      className="flex items-stretch bg-surface-2 border-b border-default overflow-x-auto"
    >
      {sessions.map((s) => {
        const isActive = s.uid === activeUid
        const isBypass = s.permissionMode === 'bypassPermissions'
        const isRenaming = renamingUid === s.uid
        // PR4: per-account indicator color. Account color takes
        // precedence over per-tab user accent (s.color) for the top
        // stripe because account identity is more load-bearing than
        // a vanity accent. If neither is set, no stripe (existing
        // behavior). Same value drives the small dot before the title
        // so the two cannot drift — the requirement from the
        // 2026-05-17 council pass.
        const accountColor = s.accountId ? accountColorById[s.accountId] : undefined
        const stripeColor = accountColor ?? s.color ?? undefined
        return (
          <div
            key={s.uid}
            draggable={!isRenaming}
            onDragStart={(e) => {
              // Selection survives the drag so the user doesn't lose context
              // mid-drag. text/plain MIME is the most widely-honored format
              // for cross-WebView drag payloads; we keep the custom MIME
              // too for future drop-target use (reorder, drag-in).
              onSelect(s.uid)
              try {
                e.dataTransfer.setData('text/plain', s.uid)
                e.dataTransfer.setData('application/glyph-session-uid', s.uid)
              } catch {
                // Some platforms throw on multiple setData calls - non-fatal.
              }
              e.dataTransfer.effectAllowed = 'move'
              // Custom drag ghost - replaces the browser's default
              // screenshot-of-the-dragged-DOM-node with a Glyph-styled
              // mini-card showing the tab title and any per-tab color.
              // The element must be in the DOM when setDragImage is
              // called, so we attach it offscreen, register it, then
              // remove it on the next tick (the browser has already
              // taken its snapshot by then).
              try {
                const ghost = document.createElement('div')
                ghost.setAttribute('dir', detectDir(s.title))
                ghost.style.cssText = [
                  'position: absolute',
                  'top: -1000px',
                  'left: -1000px',
                  'padding: 8px 14px',
                  'border-radius: 10px',
                  'background: rgba(15, 23, 42, 0.92)',
                  'color: white',
                  'font: 600 13px/1.2 ' +
                    '"Heebo", system-ui, -apple-system, "Segoe UI", sans-serif',
                  'box-shadow: 0 8px 24px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08)',
                  'pointer-events: none',
                  'white-space: nowrap',
                  'max-width: 240px',
                  'overflow: hidden',
                  'text-overflow: ellipsis',
                  s.color ? `border-top: 3px solid ${s.color}` : '',
                ].filter(Boolean).join('; ')
                ghost.textContent = s.title
                document.body.appendChild(ghost)
                // Offset so the cursor lands near the top-left of the
                // ghost (mirrors how browser tab tear-off feels).
                e.dataTransfer.setDragImage(ghost, 12, 14)
                // Schedule cleanup AFTER the browser snapshots the
                // element. requestAnimationFrame is overkill but safe;
                // setTimeout(0) also works in WebView2.
                setTimeout(() => {
                  if (ghost.parentNode) ghost.parentNode.removeChild(ghost)
                }, 0)
              } catch (err) {
                // setDragImage isn't critical - degrade to the browser
                // default ghost on failure.
                 
                console.warn('[glyph tabstrip] setDragImage failed:', err)
              }
              draggingTabUidRef.current = s.uid
              draggingScreenPosRef.current = { x: e.screenX, y: e.screenY }
               
              console.info('[glyph tabstrip] drag start', {
                uid: s.uid,
                screenX: e.screenX,
                screenY: e.screenY,
              })
              // Primary trigger: poll OS cursor vs window rect. The
              // instant the cursor leaves, fire the pop-out so the new
              // window appears under the cursor and the Rust follow-
              // loop can start tracking it for the smooth tear-off.
              dragPollStopRef.current?.()
              dragPollStopRef.current = startDragOutPoll({
                isDragging: () => draggingTabUidRef.current === s.uid,
                onLeave: (cursor) => {
                   
                  console.info('[glyph tabstrip] drag-out triggered (poll)', {
                    uid: s.uid,
                    cursor,
                  })
                  draggingTabUidRef.current = null
                  draggingScreenPosRef.current = null
                  onDragOutRef.current(s.uid, cursor)
                },
              })
            }}
            onDragEnd={(e) => {
              // Three release paths:
              //   1. Poll already popped out (ref is null) → no-op.
              //   2. Released INSIDE → cancel drag, keep tab.
              //   3. Released OUTSIDE but poll missed the crossing →
              //      pop out here using this event's coords.
              const stillTracking = draggingTabUidRef.current === s.uid
              const releasedOutside = cursorOutsideViewport(e)
               
              console.info('[glyph tabstrip] drag end', {
                uid: s.uid,
                clientX: e.clientX,
                clientY: e.clientY,
                screenX: e.screenX,
                screenY: e.screenY,
                dropEffect: e.dataTransfer.dropEffect,
                stillTrackingDrag: stillTracking,
                releasedOutside,
              })
              if (stillTracking && releasedOutside) {
                const pos = draggingScreenPosRef.current ?? {
                  x: e.screenX,
                  y: e.screenY,
                }
                 
                console.info(
                  '[glyph tabstrip] drag-out triggered (dragend fallback)',
                  { uid: s.uid, pos }
                )
                onDragOutRef.current(s.uid, pos)
              }
              draggingTabUidRef.current = null
              draggingScreenPosRef.current = null
              dragPollStopRef.current?.()
              dragPollStopRef.current = null
              setDropTargetUid(null)
            }}
            onClick={() => !isRenaming && onSelect(s.uid)}
            onDoubleClick={(e) => {
              // Double-click on a tab starts inline rename. Mirrors the
              // workspace-pill double-click in StatusBar so users get the
              // same affordance in two natural places.
              e.preventDefault()
              e.stopPropagation()
              onStartRename(s.uid)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              onContextMenu(s.uid, e)
            }}
            onDragOver={(e) => {
              // preventDefault is REQUIRED to make this element a valid
              // drop target - without it the browser refuses drops here
              // and dropEffect stays 'none'. Only allow when a Glyph tab
              // is being dragged and it's a DIFFERENT tab (no self-swap).
              const draggingUid = draggingTabUidRef.current
              if (!draggingUid || draggingUid === s.uid) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              if (dropTargetUid !== s.uid) {
                setDropTargetUid(s.uid)
              }
            }}
            onDragLeave={(e) => {
              // Clear the highlight only when leaving THIS tab to another
              // element (not to a child). relatedTarget=null means leaving
              // the document entirely, handled at the document level.
              if (
                dropTargetUid === s.uid &&
                e.relatedTarget !== null &&
                !(e.currentTarget as Node).contains(e.relatedTarget as Node)
              ) {
                setDropTargetUid(null)
              }
            }}
            onDrop={(e) => {
              const draggingUid = draggingTabUidRef.current
              if (!draggingUid || draggingUid === s.uid) return
              e.preventDefault()
               
              console.info('[glyph tabstrip] reorder drop', {
                source: draggingUid,
                target: s.uid,
              })
              setDropTargetUid(null)
              onReorder(draggingUid, s.uid)
              // Clear refs immediately so dragend (which still fires)
              // doesn't think we're still mid-tear-off.
              draggingTabUidRef.current = null
              draggingScreenPosRef.current = null
            }}
            // Per-tab top stripe: account color (PR4) takes precedence;
            // falls back to per-tab user accent (s.color). 3px for the
            // account stripe vs 2px for the legacy accent — slightly
            // thicker because account identity is the dominant signal.
            // The active tab still gets a bottom underline keyed to
            // var(--glyph-accent) for the user-customizable accent.
            //
            // CSS gotcha: borderTopColor + borderTopWidth alone do
            // NOT render a border — `borderTopStyle` must be 'solid'
            // too. The earlier version relied on a `border-t-solid`
            // Tailwind class that doesn't actually exist (Tailwind
            // exposes `border-solid` globally, not `border-t-solid`),
            // so the stripe silently never rendered. Setting all three
            // inline guarantees it shows up.
            style={{
              ...(stripeColor
                ? {
                    borderTopColor: stripeColor,
                    borderTopWidth: accountColor ? 3 : 2,
                    borderTopStyle: 'solid',
                  }
                : null),
              ...(isActive
                ? {
                    boxShadow: 'inset 0 -2px 0 0 var(--glyph-accent)',
                  }
                : null),
            }}
            className={`group cursor-pointer flex items-center gap-2 px-3 py-2 border-l border-default text-sm shrink-0 max-w-[220px] ${
              isActive
                ? 'bg-surface-0 text-fg-1'
                : 'text-fg-2 hover:bg-surface-1'
            } ${!stripeColor && isBypass ? 'border-t-2 border-t-red-500' : ''} ${
              dropTargetUid === s.uid ? 'bg-blue-50 dark:bg-blue-900/40' : ''
            }`}
          >
            {accountColor && (
              <span
                // PR4 per-tab account dot. Same color as the stripe (both
                // read from `accountColor`) so the two can never disagree.
                // 8px disc with a 1px translucent ring so it stays
                // visible on both light and dark theme tabs — a flat
                // 6px disc was invisible on the dark theme (the bug
                // 2026-05-17 testing reported as "no colors at all").
                title={`Account ${s.accountId ?? ''}`}
                className="inline-block w-2 h-2 rounded-full shrink-0"
                style={{
                  backgroundColor: accountColor,
                  boxShadow: '0 0 0 1px rgba(255,255,255,0.25)',
                }}
                aria-hidden
              />
            )}
            {s.isStreaming && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
            )}
            {!s.isStreaming && s.hasUnread && (
              <span
                title={tr('modals:tabTooltips.newReply')}
                className="inline-block w-2 h-2 rounded-full bg-blue-500 shrink-0"
              />
            )}
            {s.muted && (
              <span
                title={tr('modals:tabTooltips.muted')}
                className="text-fg-3 text-xs shrink-0 leading-none"
                aria-label={tr('modals:tabTooltips.mutedAria')}
              >
                🔕
              </span>
            )}
            {isRenaming ? (
              <TabRenameInput
                initial={s.title}
                onCommit={(next) => onCommitRename(s.uid, next)}
                onCancel={onCancelRename}
              />
            ) : (
              <span className="truncate" dir={detectDir(s.title)}>
                {s.title}
              </span>
            )}
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation()
                onClose(s.uid)
              }}
              className="opacity-40 hover:opacity-100 hover:text-red-600 shrink-0 px-1 leading-none"
              aria-label={tr('tabs.closeAria')}
            >
              ×
            </span>
          </div>
        )
      })}
      <button
        onClick={onNew}
        // border-l → border-s so the divider lands on the inline-start
        // edge of the "+ New chat" button in both Hebrew (right) and
        // English (left).
        className="px-3 py-2 text-fg-2 hover:text-fg-1 hover:bg-surface-1 border-s border-default text-sm"
        aria-label={tr('tabs.newTabAria')}
      >
        {tr('tabs.newTab')}
      </button>
    </div>
  )
}

// Compact color picker modal. HTML5 <input type="color"> gives us a full
// native RGB picker on every supported platform - no extra dep, integrates
// with the OS color dialog (Windows includes named-palette + RGB + HSL).
// Hex preview + a few quick swatches sit alongside, plus a "clear" action
// that maps to `null` (no accent).
interface ColorPickerModalProps {
  title: string
  current: string | null
  onSelect: (color: string | null) => void
  onClose: () => void
}

function ColorPickerModal({ title, current, onSelect, onClose }: ColorPickerModalProps) {
  const { t: tr } = useTranslation('modals')
   
  console.info('[glyph colorpicker] rendered', { current })
  const [value, setValue] = useState(current ?? '#3b82f6')
  useEffect(() => {
     
    console.info('[glyph colorpicker] mounted')
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        onSelect(value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
       
      console.info('[glyph colorpicker] unmounted')
    }
  }, [value, onSelect, onClose])

  // A small swatch palette keeps single-click picks fast without forcing
  // the user through the OS dialog. Chosen for distinct hues at the same
  // saturation/value so each tab stays easy to tell apart.
  const swatches = [
    '#ef4444', // red
    '#f97316', // orange
    '#f59e0b', // amber
    '#10b981', // emerald
    '#06b6d4', // cyan
    '#3b82f6', // blue
    '#8b5cf6', // violet
    '#ec4899', // pink
  ]

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-sm w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">🎨 {title}</h2>
          <button
            onClick={onClose}
            className="text-fg-3 hover:text-fg-1 text-2xl leading-none"
            aria-label={tr('colorPicker.closeAria')}
          >
            ×
          </button>
        </div>
        <div className="px-6 py-4 space-y-4">
          <div className="flex items-center gap-3">
            <input
              type="color"
              value={value}
              onChange={(e) => {

                console.info('[glyph colorpicker] value changed', { value: e.target.value })
                setValue(e.target.value)
              }}
              className="w-16 h-16 rounded cursor-pointer border border-strong"
              aria-label={tr('colorPicker.rgbAria')}
            />
            <div className="flex-1">
              <input
                dir="ltr"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="w-full font-mono text-sm border border-strong rounded-lg px-3 py-1.5 focus:border-blue-500 focus:outline-none"
                placeholder="#3b82f6"
              />
              <div
                className="mt-2 h-8 rounded border border-default"
                style={{ background: value }}
                title={tr('colorPicker.previewTitle')}
              />
            </div>
          </div>
          <div>
            <span className="text-xs text-fg-2 block mb-1">{tr('colorPicker.quickColors')}</span>
            <div className="flex flex-wrap gap-2">
              {swatches.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setValue(c)}
                  className={`w-7 h-7 rounded-full border-2 ${
                    value.toLowerCase() === c ? 'border-fg-1' : 'border-default'
                  }`}
                  style={{ background: c }}
                  title={c}
                  aria-label={`Pick ${c}`}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="text-sm px-3 py-1.5 rounded-lg border border-strong hover:bg-surface-0 text-fg-2"
          >
            {tr('colorPicker.clear')}
          </button>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="text-sm px-4 py-1.5 rounded-lg border border-strong hover:bg-surface-0"
            >
              {tr('colorPicker.cancel')}
            </button>
            <button
              onClick={() => onSelect(value)}
              className="text-sm px-4 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700"
            >
              {tr('colorPicker.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// Inline rename input that swaps in for the tab title. Submit on Enter,
// abort on Escape, also commit on blur - mirrors the workspace-pill
// rename pattern in StatusBar.
function TabRenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string
  onCommit: (next: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  return (
    <input
      ref={ref}
      value={value}
      dir="auto"
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return
        if (e.key === 'Enter') {
          e.preventDefault()
          const trimmed = value.trim()
          if (trimmed && trimmed !== initial) onCommit(trimmed)
          else onCancel()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
      onBlur={() => {
        const trimmed = value.trim()
        if (trimmed && trimmed !== initial) onCommit(trimmed)
        else onCancel()
      }}
      className="bg-surface-0 border border-blue-400 rounded px-1.5 py-0.5 text-sm w-32 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-500"
    />
  )
}

interface StatusBarProps {
  active: Session | undefined
  cwd: string | null
  config: StatusBarConfig
  gitBranch: string | null
  onChooseWorkspace: () => void
  onWorkspaceContextMenu: (e: React.MouseEvent) => void
  onWorkspaceDoubleClick: () => void
  renaming: boolean
  onRenameCommit: (newName: string) => void
  onRenameCancel: () => void
  onOpenAccount: () => void
  onOpenBranchPicker: () => void
  // Resolved binary theme so the toggle can show the right icon even when
  // the user's choice is 'auto' (we still need to display sun vs moon based
  // on what the OS resolved to). Updated by the App when glyphSettings.theme
  // changes OR when the OS pref changes while in 'auto'.
  resolvedTheme: 'light' | 'dark'
  // Left-click: flip to the opposite explicit choice. Sidesteps 'auto' so the
  // toggle behaves predictably for the lazy-user bar - one tap, one result.
  onToggleTheme: () => void
  // Right-click: open the full /theme picker so 'auto' (follow OS) is still
  // reachable without forcing it into the click-toggle cycle.
  onOpenThemePicker: () => void
  // Open the Glyph Settings view (PR-1 spine - see
  // _plans/2026-05-16-glyph-settings.md). Header gear is paired with the
  // theme toggle and account button so the three header chips read as a
  // single "user controls" cluster.
  onOpenSettings: () => void
  // Logo right-click menu: opens the About modal. Other items in that menu
  // map to existing props (onOpenAccount/onOpenSettings/onToggleTheme) or
  // fire inline (external links, reload), so About is the only one that
  // needs new parent state.
  onOpenAbout: () => void
  // Unified context-menu opener. The logo's right-click is dispatched
  // through this so it shares the same shell, positioning, dark-mode and
  // RTL behavior as every other right-click in Glyph.
  openContextMenu: (e: React.MouseEvent, items: ContextMenuItem[], source: string) => void
  // Quick language switch in the header cluster. `language` is the user's
  // chosen setting ('system' | 'en' | 'he'); `resolvedLanguage` is what
  // 'system' currently resolves to so the chip can show the actual active
  // locale in its tooltip. Click cycles, right-click opens a picker.
  language: LanguageChoice
  resolvedLanguage: ActiveLanguage
  onCycleLanguage: () => void
  onPickLanguage: (choice: LanguageChoice) => void
  // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md): drift pill.
  // Rendered to the LEFT of the settings gear when a `new` gap exists
  // AND the banner toggle is on. The Outsider critique in the master
  // plan was firm: name the most recent gap, don't show a counter.
  driftPill: { name: string; kind: GapKind } | null
  onOpenClaudeCoverage: () => void
}

// Tier colors for the context-usage progress bar and the rate-limit pills.
// Three thresholds keep visual noise low: a healthy session stays in the
// emerald range, mid-session warning enters amber, and any segment that
// crosses 80% turns rose so it's impossible to miss. Same scale governs
// 5-hour and 7-day rate limits since the user instinct is the same:
// "how close am I to a wall I shouldn't hit?"
function tierClasses(pct: number): { bar: string; text: string; bg: string; ring: string } {
  if (pct >= 80) {
    return {
      bar: 'bg-rose-500',
      text: 'text-rose-700 dark:text-rose-300',
      bg: 'bg-rose-50 dark:bg-rose-950/40',
      ring: 'ring-rose-200 dark:ring-rose-900/50',
    }
  }
  if (pct >= 50) {
    return {
      bar: 'bg-amber-500',
      text: 'text-amber-700 dark:text-amber-300',
      bg: 'bg-amber-50 dark:bg-amber-950/40',
      ring: 'ring-amber-200 dark:ring-amber-900/50',
    }
  }
  return {
    bar: 'bg-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-300',
    bg: 'bg-emerald-50 dark:bg-emerald-950/40',
    ring: 'ring-emerald-200 dark:ring-emerald-900/50',
  }
}

// "Resets in 2h 14m" / "Resets in 3d 5h" - same time-distance idiom the
// CLI uses, but rendered in compact units so it fits in a tooltip without
// wrapping. Returns null when the timestamp is in the past (claude
// occasionally sends a `resets_at` that's already elapsed if the user
// hits a roll-over; we treat that as "any minute now").
function formatResetsIn(epochSeconds: number | null): string {
  if (epochSeconds == null) return 'soon'
  const deltaMs = epochSeconds * 1000 - Date.now()
  if (deltaMs <= 0) return 'any minute'
  const totalMin = Math.round(deltaMs / 60_000)
  if (totalMin < 60) return `${totalMin}m`
  const hrs = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  if (hrs < 24) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`
  const days = Math.floor(hrs / 24)
  const remHrs = hrs % 24
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`
}

function StatusBar({
  active,
  cwd,
  config,
  gitBranch,
  onChooseWorkspace,
  onWorkspaceContextMenu,
  onWorkspaceDoubleClick,
  renaming,
  onRenameCommit,
  onRenameCancel,
  onOpenAccount,
  onOpenBranchPicker,
  resolvedTheme,
  onToggleTheme,
  onOpenThemePicker,
  onOpenSettings,
  onOpenAbout,
  openContextMenu,
  language,
  resolvedLanguage,
  onCycleLanguage,
  onPickLanguage,
  driftPill,
  onOpenClaudeCoverage,
}: StatusBarProps) {
  const { t: tr } = useTranslation('chrome')
  const t = active?.totalTokens
  const totalTokens = t ? t.input + t.output + t.cacheRead + t.cacheCreation : 0
  const workspaceName = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : null
  // Resolve the context window from the session's own field first, then
  // fall back to the model lookup. Null when the model isn't recognised
  // (e.g. a custom alias) - that case hides the context bar.
  const contextWindow = resolveContextWindow(active?.model, active?.contextWindowSize)
  // Used percentage. Per claude's docs the denominator is the sum of
  // input + output tokens (cache reads/writes don't count against the
  // active window). Clamp at 100 so the bar fill never overflows on edge
  // cases where claude reports more tokens than the published window.
  const contextUsedTokens = t ? t.input + t.output : 0
  const contextUsedPct =
    contextWindow && contextWindow > 0
      ? Math.min(100, (contextUsedTokens / contextWindow) * 100)
      : null
  const fiveHour = active?.rateLimits?.fiveHour
  const sevenDay = active?.rateLimits?.sevenDay
  const [draft, setDraft] = useState(workspaceName ?? '')
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (renaming) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: initializes the inline-rename draft when the user enters rename mode; gated on `renaming` so it only fires on the open transition.
      setDraft(workspaceName ?? '')
      // Focus + select-all after render so the user can immediately type.
      queueMicrotask(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [renaming, workspaceName])
  return (
    <header
      dir="ltr"
      className="border-b border-default bg-surface-0 px-6 py-2 flex items-center justify-between text-sm"
    >
      <div className="flex items-center gap-3">
        <div
          // Suppress the WebView's default image context menu ("Save image as",
          // "Copy image", "Inspect" …) and open Glyph's shared right-click
          // menu instead. Same component every other right-click in the app
          // uses, so layout/RTL/dark-mode/clamping behavior stays consistent.
          onContextMenu={(e) => {
            const items: ContextMenuItem[] = [
              {
                id: 'account',
                label: tr('menus.logoAccount'),
                action: () => onOpenAccount(),
              },
              {
                id: 'settings',
                label: tr('menus.logoSettings'),
                action: () => onOpenSettings(),
              },
              {
                id: 'toggle-theme',
                label: tr('menus.logoToggleTheme'),
                action: () => onToggleTheme(),
              },
              { kind: 'separator' },
              {
                id: 'claude-docs',
                label: tr('menus.logoClaudeDocs'),
                action: () => {
                  const url = 'https://docs.claude.com/en/docs/claude-code/overview'
                  console.info('[glyph logo] open claude docs', { url })
                  void openUrl(url)
                },
              },
              {
                id: 'github',
                label: tr('menus.logoGithub'),
                action: () => {
                  const url = 'https://github.com/kritix-ops/Glyph'
                  console.info('[glyph logo] open github', { url })
                  void openUrl(url)
                },
              },
              {
                id: 'about',
                label: tr('menus.logoAbout'),
                action: () => onOpenAbout(),
              },
              { kind: 'separator' },
              {
                id: 'reload',
                label: tr('menus.logoReload'),
                action: () => window.location.reload(),
              },
            ]
            openContextMenu(e, items, 'logo')
          }}
          className="flex items-center"
        >
          <img
            src="/logo-text-light.png"
            alt="Glyph"
            draggable={false}
            className="h-7 w-auto block dark:hidden select-none"
          />
          <img
            src="/logo-text-dark.png"
            alt="Glyph"
            draggable={false}
            className="h-7 w-auto hidden dark:block select-none"
          />
        </div>
        {/* Subtle attribution to kritix.io. Sized down two steps from the
            chrome text so the brand reads as a credit, not a navigation
            item. Same opener as the About modal's copyright link.
            dir="auto" so the inner string picks its direction from the
            first strong character — Hebrew "מאת" renders RTL (so visually
            "kritix.io מאת"), English "by" stays LTR — even though this
            button lives inside the header which is forced dir="ltr" for
            the file-path / token / model segments. */}
        <button
          type="button"
          dir="auto"
          onClick={() => {
            const url = 'https://www.kritix.io'
            console.info('[glyph header] open kritix', { url })
            void openUrl(url)
          }}
          title={tr('about.madeByTitle')}
          className="text-[11px] text-fg-3 hover:text-fg-1 hover:underline transition-colors"
        >
          {tr('about.madeBy')}
        </button>
        <span className="text-fg-3">·</span>
        {renaming && workspaceName ? (
          <span className="flex items-center gap-1">
            <span aria-hidden className="text-fg-3">📁</span>
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const trimmed = draft.trim()
                  if (!trimmed || trimmed === workspaceName) {
                    onRenameCancel()
                  } else {
                    onRenameCommit(trimmed)
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  onRenameCancel()
                }
              }}
              onBlur={() => onRenameCancel()}
              className="border border-strong rounded px-1.5 py-0.5 text-sm font-mono w-48 focus:outline-none focus:border-indigo-500"
            />
          </span>
        ) : (
          <button
            type="button"
            onClick={onChooseWorkspace}
            onDoubleClick={(e) => {
              e.preventDefault()
              if (workspaceName) onWorkspaceDoubleClick()
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              onWorkspaceContextMenu(e)
            }}
            title={
              cwd
                ? `${cwd}\n(click to switch · double-click to rename · right-click for more)`
                : 'Choose workspace'
            }
            className="text-fg-2 hover:text-fg-1 hover:underline truncate max-w-xs flex items-center gap-1"
          >
            <span aria-hidden className="text-fg-3">📁</span>
            <span className="truncate">{workspaceName ?? 'Choose workspace…'}</span>
          </button>
        )}
        {/* Git branch chip - sits next to the workspace because branch is
            project context, not session metric. Hidden when not in a git
            repo (gitBranch === null). Click opens BranchPickerModal so
            the chip doubles as a switcher. */}
        {config.showGitBranch && gitBranch && cwd && (
          <button
            type="button"
            onClick={onOpenBranchPicker}
            title={`branch: ${gitBranch}\n(click to switch)`}
            className="ml-1 inline-flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 px-2 py-0.5 text-[11px] font-mono text-indigo-700 dark:text-indigo-300 ring-1 ring-inset ring-indigo-200 dark:ring-indigo-900/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 transition-colors"
          >
            <span aria-hidden className="text-indigo-400 dark:text-indigo-500">⎇</span>
            <span className="max-w-[120px] truncate">{gitBranch}</span>
          </button>
        )}
      </div>
      <div className="flex items-center gap-3 text-fg-2 dark:text-fg-3 font-mono text-xs">
        {/* Rich pills group - context window progress + rate limit chips.
            Rendered as standalone components (not bullet-separated text)
            so they read as visual instruments rather than fields in a
            list. A subtle vertical divider separates this group from the
            classic detail segments. */}
        {config.showContext && contextUsedPct != null && contextWindow != null && (() => {
          const tier = tierClasses(contextUsedPct)
          const usedLabel = formatTokens(contextUsedTokens)
          const sizeLabel = formatTokens(contextWindow)
          return (
            <div
              title={`Context window\n${usedLabel} / ${sizeLabel} tokens (${contextUsedPct.toFixed(1)}%)`}
              className={`inline-flex items-center gap-2 rounded-full ${tier.bg} ring-1 ring-inset ${tier.ring} px-2 py-0.5`}
            >
              <span className="text-[10px] uppercase tracking-wide text-fg-2 dark:text-fg-3">
                ctx
              </span>
              <div
                className="relative h-1.5 w-20 rounded-full bg-surface-3 dark:bg-surface-3 overflow-hidden"
                role="progressbar"
                aria-valuenow={Math.round(contextUsedPct)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`absolute inset-y-0 left-0 ${tier.bar} transition-[width] duration-300`}
                  style={{ width: `${contextUsedPct}%` }}
                />
              </div>
              <span className={`${tier.text} text-[11px] tabular-nums font-mono`}>
                {contextUsedPct < 1 ? '<1' : Math.round(contextUsedPct)}%
              </span>
            </div>
          )
        })()}
        {config.showRateLimits && (fiveHour || sevenDay) && (
          <div className="inline-flex items-center gap-1.5">
            {fiveHour && (() => {
              const tier = tierClasses(fiveHour.usedPercentage)
              return (
                <span
                  title={`Rolling 5-hour usage: ${fiveHour.usedPercentage.toFixed(1)}%\nResets in ${formatResetsIn(fiveHour.resetsAt)}`}
                  className={`inline-flex items-center gap-1 rounded-full ${tier.bg} ring-1 ring-inset ${tier.ring} px-2 py-0.5`}
                >
                  <span className="text-[10px] uppercase tracking-wide text-fg-2 dark:text-fg-3">
                    5h
                  </span>
                  <span className={`${tier.text} text-[11px] tabular-nums font-mono`}>
                    {Math.round(fiveHour.usedPercentage)}%
                  </span>
                </span>
              )
            })()}
            {sevenDay && (() => {
              const tier = tierClasses(sevenDay.usedPercentage)
              return (
                <span
                  title={`Rolling 7-day usage: ${sevenDay.usedPercentage.toFixed(1)}%\nResets in ${formatResetsIn(sevenDay.resetsAt)}`}
                  className={`inline-flex items-center gap-1 rounded-full ${tier.bg} ring-1 ring-inset ${tier.ring} px-2 py-0.5`}
                >
                  <span className="text-[10px] uppercase tracking-wide text-fg-2 dark:text-fg-3">
                    7d
                  </span>
                  <span className={`${tier.text} text-[11px] tabular-nums font-mono`}>
                    {Math.round(sevenDay.usedPercentage)}%
                  </span>
                </span>
              )
            })()}
          </div>
        )}
        {/* Subtle vertical divider between the rich pills (left) and the
            classic detail segments (right). Only renders when at least
            one pill AND at least one detail segment are visible. */}
        {((config.showContext && contextUsedPct != null) ||
          (config.showRateLimits && (fiveHour || sevenDay))) &&
          (config.showModel || config.showTokens || config.showCost || config.showState) && (
            <div className="h-3 w-px bg-surface-3 dark:bg-surface-3" aria-hidden />
          )}
        {/* Build the visible segments first, then interleave separators -
            avoids a leading/trailing "·" when the first/last segment is off. */}
        {(() => {
          const segments: ReactNode[] = []
          if (config.showModel) {
            segments.push(<span key="model">{active?.model ?? '-'}</span>)
          }
          if (config.showTokens) {
            segments.push(
              <span
                key="tokens"
                title={
                  t
                    ? `${t.output} out / ${t.input} in / ${t.cacheRead} cached / ${t.cacheCreation} cache-write`
                    : '0 tokens'
                }
              >
                {formatTokens(totalTokens)} tok
              </span>
            )
          }
          if (config.showCost) {
            segments.push(
              <span key="cost">${(active?.totalCost ?? 0).toFixed(4)}</span>
            )
          }
          if (config.showState) {
            segments.push(
              <span
                key="state"
                className={
                  active?.isStreaming
                    ? 'text-amber-600'
                    : active?.claudeSessionId
                    ? 'text-emerald-600'
                    : 'text-fg-3'
                }
              >
                {active?.isStreaming
                  ? 'streaming'
                  : active?.claudeSessionId
                  ? `session ${active.claudeSessionId.slice(0, 8)}`
                  : 'idle'}
              </span>
            )
          }
          return segments.flatMap((seg, i) =>
            i === 0 ? [seg] : [<span key={`sep-${i}`}>·</span>, seg]
          )
        })()}
        <button
          onClick={() => {
            console.info('[glyph theme] toggle clicked', {
              from: resolvedTheme,
              to: resolvedTheme === 'dark' ? 'light' : 'dark',
            })
            onToggleTheme()
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            console.info('[glyph theme] picker opened via toggle right-click')
            onOpenThemePicker()
          }}
          title={
            resolvedTheme === 'dark'
              ? tr('topBar.themeToLight')
              : tr('topBar.themeToDark')
          }
          aria-label={
            resolvedTheme === 'dark' ? tr('topBar.themeToLight') : tr('topBar.themeToDark')
          }
          aria-pressed={resolvedTheme === 'dark'}
          // ms-2 (margin-inline-start) replaces the previous ml-2 so the
          // gap stays on the "before" side regardless of UI direction.
          className="ms-2 w-6 h-6 rounded-full border border-strong text-fg-2 hover:text-fg-1 hover:bg-surface-1 flex items-center justify-center text-xs transition-colors"
        >
          {resolvedTheme === 'dark' ? (
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2" />
              <path d="M12 20v2" />
              <path d="m4.93 4.93 1.41 1.41" />
              <path d="m17.66 17.66 1.41 1.41" />
              <path d="M2 12h2" />
              <path d="M20 12h2" />
              <path d="m6.34 17.66-1.41 1.41" />
              <path d="m19.07 4.93-1.41 1.41" />
            </svg>
          ) : (
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>
        {(() => {
          // Quick language switch. Click cycles system → en → he → system.
          // Right-click opens the shared context menu with all three options
          // so power users can jump straight to a specific locale.
          // The chip shows what the USER chose ('system' / 'en' / 'he'),
          // and the tooltip discloses what 'system' resolved to so the
          // user can sanity-check.
          const labelFor = (c: LanguageChoice): string =>
            c === 'system' ? tr('topBar.languageAuto')
              : c === 'en' ? tr('topBar.languageEnglish')
              : tr('topBar.languageHebrew')
          const chipText =
            language === 'system' ? null
              : language === 'en' ? 'EN'
              : 'עב'
          const currentLabel =
            language === 'system'
              ? `${tr('topBar.languageAuto')} → ${
                  resolvedLanguage === 'he' ? 'עברית' : 'English'
                }`
              : labelFor(language)
          return (
            <button
              onClick={() => {
                console.info('[glyph i18n] cycle clicked', { from: language })
                onCycleLanguage()
              }}
              onContextMenu={(e) => {
                const items: ContextMenuItem[] = (
                  ['system', 'en', 'he'] as const
                ).map((choice) => ({
                  id: `lang-${choice}`,
                  label: labelFor(choice),
                  // Show a leading marker on the active choice so the open
                  // menu visually confirms which one is set.
                  title: choice === language ? '●' : undefined,
                  action: () => {
                    console.info('[glyph i18n] pick from menu', {
                      from: language,
                      to: choice,
                    })
                    onPickLanguage(choice)
                  },
                }))
                openContextMenu(e, items, 'language')
              }}
              title={tr('topBar.languageTitle', { current: currentLabel })}
              aria-label={tr('topBar.languageAriaLabel', { current: currentLabel })}
              className="w-6 h-6 rounded-full border border-strong text-fg-2 hover:text-fg-1 hover:bg-surface-1 flex items-center justify-center text-[10px] font-medium transition-colors"
            >
              {chipText ? (
                // Explicit locale: tiny 2-char code. Always rendered LTR
                // so the Hebrew "עב" doesn't reorder around adjacent chars.
                <span dir="ltr" className="leading-none">
                  {chipText}
                </span>
              ) : (
                // System: globe icon. Small enough to fit beside the other
                // chips without crowding.
                <svg
                  aria-hidden
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="M2 12h20" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
              )}
            </button>
          )
        })()}
        {/* Phase 4 drift pill: visible only when a `new` gap exists AND
            the user hasn't turned off the banner. Names the most recent
            gap (master plan: counter is meaningless, name is actionable).
            Clicking opens Settings → Claude Coverage. */}
        {driftPill && (
          <button
            type="button"
            onClick={() => {
              console.info('[drift pill] open', {
                name: driftPill.name,
                kind: driftPill.kind,
              })
              onOpenClaudeCoverage()
            }}
            title={tr('topBar.driftPillTitle', {
              kind: driftPill.kind,
              name: driftPill.name,
            })}
            aria-label={tr('topBar.driftPillAria', {
              kind: driftPill.kind,
              name: driftPill.name,
            })}
            className="inline-flex items-center gap-1 h-6 px-2 rounded-full border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-[11px] font-medium transition-colors max-w-[14rem]"
          >
            <span aria-hidden className="text-amber-600">✦</span>
            <span dir="auto" className="truncate">
              {tr('topBar.driftPillLabel', { name: driftPill.name })}
            </span>
          </button>
        )}
        <button
          onClick={() => {
            console.info('[glyph settings] view opened', { source: 'gear' })
            onOpenSettings()
          }}
          title={tr('topBar.settingsTitle')}
          aria-label={tr('topBar.settings')}
          className="w-6 h-6 rounded-full border border-strong text-fg-2 hover:text-fg-1 hover:bg-surface-1 flex items-center justify-center text-xs transition-colors"
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <button
          onClick={onOpenAccount}
          title={tr('topBar.accountAndUsage')}
          aria-label={tr('topBar.accountAndUsage')}
          className="w-6 h-6 rounded-full border border-strong text-fg-2 hover:text-fg-1 hover:bg-surface-1 flex items-center justify-center text-xs"
        >
          👤
        </button>
      </div>
    </header>
  )
}

// ─────────────────────────────────────────────────────────────────
// Unified context-menu system (_plans/2026-05-17-unified-context-menu.md).
//
// Every right-click in Glyph (tabs, workspace, file tree, sidebar sessions,
// logo) flows through `openContextMenuAt(e, items)` and renders via
// `ContextMenuShell`. Replaces the prior split where most menus used
// Tauri's native Menu.popup() and one used a local HTML popover - the OS
// menus broke RTL alignment for Hebrew users on an English Windows.
//
// The shell measures itself after mounting (useLayoutEffect) and clamps
// to the viewport so the menu is never partially off-screen no matter
// how narrow the window is or whether a sidebar is open.
// ─────────────────────────────────────────────────────────────────

export type ContextMenuItem =
  | {
      kind?: 'item'
      id: string
      label: string
      action: () => void
      enabled?: boolean
      // Optional tooltip on hover. Useful for disabled items where the
      // label alone doesn't explain why something is unavailable.
      title?: string
      // Optional 'danger' tone (e.g. delete). Renders red, hover deepens.
      tone?: 'default' | 'danger'
    }
  | { kind: 'separator' }

export interface ContextMenuState {
  // Cursor coords in viewport space at the moment the menu opened.
  x: number
  y: number
  items: ContextMenuItem[]
  // Optional label for the open log line. Helps tell sites apart in the
  // console without grepping through item ids.
  source?: string
}

interface ContextMenuShellProps {
  state: ContextMenuState | null
  dir: 'ltr' | 'rtl' | 'auto'
  onClose: () => void
}

function ContextMenuShell({ state, dir, onClose }: ContextMenuShellProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  // Position is re-derived by the layout effect below every time `state`
  // changes. We deliberately do NOT reset to null between opens — doing so
  // in a regular useEffect would fire AFTER the layout effect (and after
  // the paint), hiding the menu the user just opened. The layout effect's
  // own [state, dir] deps cover the recompute.
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    if (!state) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        console.info('[glyph context-menu] closed', { reason: 'escape', source: state.source })
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state, onClose])

  // Measure + clamp once the menu is in the DOM. Directional preference
  // (RTL anchors right edge at cursor, LTR anchors left) wins when there's
  // room; clamping with an 8px viewport margin wins when there isn't -
  // covers narrow windows, sidebar-pushed layouts, and corner cases. The
  // menu is *never* allowed to render off-screen.
  useLayoutEffect(() => {
    if (!state) return
    if (!menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const margin = 8
    const viewportW = window.innerWidth
    const viewportH = window.innerHeight

    let left = dir === 'rtl' ? state.x - rect.width : state.x
    let top = state.y

    if (left + rect.width > viewportW - margin) {
      left = viewportW - rect.width - margin
    }
    if (left < margin) left = margin
    if (top + rect.height > viewportH - margin) {
      top = viewportH - rect.height - margin
    }
    if (top < margin) top = margin

    console.info('[glyph context-menu] positioned', {
      source: state.source,
      requested: { x: state.x, y: state.y, dir },
      measured: { w: Math.round(rect.width), h: Math.round(rect.height) },
      final: { top, left },
      viewport: { w: viewportW, h: viewportH },
    })
    setPosition({ top, left })
  }, [state, dir])

  if (!state) return null

  // Plain gray utilities only - this project flips Tailwind's --color-gray-*
  // vars under .dark (see index.css), so adding dark: variants here would
  // invert the colors (e.g. gray-800 resolves to near-white in dark mode).
  const baseItemClass =
    'w-full text-start px-3 py-1.5 text-sm transition-colors cursor-default whitespace-nowrap'
  const itemToneClass = (tone: 'default' | 'danger', enabled: boolean): string => {
    if (!enabled) return 'text-fg-3 cursor-not-allowed'
    if (tone === 'danger') return 'text-red-600 hover:bg-red-50'
    return 'text-fg-1 hover:bg-surface-2'
  }
  const separatorClass = 'my-1 border-t border-default'

  // First paint: render off-screen and invisible so we can measure. Second
  // paint (after useLayoutEffect): real coordinates and visible.
  const menuStyle: React.CSSProperties = position
    ? { top: position.top, left: position.left, visibility: 'visible' }
    : { top: 0, left: 0, visibility: 'hidden' }

  return (
    <>
      {/* Transparent backdrop catches outside clicks. mousedown (not click)
          so it fires before any focus shift the underlying control might do. */}
      <div
        className="fixed inset-0 z-[60]"
        onMouseDown={() => {
          console.info('[glyph context-menu] closed', {
            reason: 'outside-click',
            source: state.source,
          })
          onClose()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          console.info('[glyph context-menu] closed', {
            reason: 'right-click-outside',
            source: state.source,
          })
          onClose()
        }}
      />
      <div
        ref={menuRef}
        role="menu"
        dir={dir}
        style={menuStyle}
        className="fixed z-[61] min-w-[220px] py-1 rounded-lg shadow-xl border border-default bg-surface-0"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {state.items.map((item, idx) => {
          if (item.kind === 'separator') {
            return <div key={`sep-${idx}`} className={separatorClass} role="separator" />
          }
          const enabled = item.enabled !== false
          const tone = item.tone ?? 'default'
          return (
            <button
              key={item.id}
              role="menuitem"
              type="button"
              disabled={!enabled}
              title={item.title}
              className={`${baseItemClass} ${itemToneClass(tone, enabled)}`}
              onClick={() => {
                if (!enabled) return
                console.info('[glyph context-menu] pick', {
                  source: state.source,
                  id: item.id,
                })
                item.action()
                onClose()
              }}
            >
              {item.label}
            </button>
          )
        })}
      </div>
    </>
  )
}

// Opener helper. Each consumer keeps `[contextMenu, setContextMenu]` and
// calls `openContextMenuAt(e, items, source, setContextMenu)` from any
// right-click handler. preventDefault is centralized so callers don't
// forget it.
function openContextMenuAt(
  e: React.MouseEvent,
  items: ContextMenuItem[],
  source: string,
  setState: (s: ContextMenuState) => void,
) {
  e.preventDefault()
  e.stopPropagation()
  console.info('[glyph context-menu] opened', {
    source,
    x: e.clientX,
    y: e.clientY,
    itemCount: items.length,
  })
  setState({ x: e.clientX, y: e.clientY, items, source })
}

// (v0.6 cleanup) AuthStatus interface removed — the modal used to call
// get_auth_status directly. It now reads from accountsFile.lastKnown
// which has the same fields under a different (per-account) shape. If
// a future surface needs to call get_auth_status again, re-declare here.

// Friendly Hebrew/English label for the raw `authMethod` and `subscriptionType`
// strings the CLI emits. Falls back to the raw value so an unknown future
// variant still surfaces something readable.
function prettyAuthMethod(
  raw: string | null,
  tr?: (key: string) => string,
): string {
  if (!raw) return '-'
  if (raw === 'claude.ai') return 'Claude AI'
  // "Anthropic Direct" — the only label here that's not a literal
  // product name, so it goes through i18n. Callers should pass the
  // active translator; falls back to the i18n singleton so the label
  // still respects the current UI language when called from module
  // scope without a component-bound `tr`.
  if (raw === 'firstParty') {
    return tr ? tr('account:authMethods.firstParty') : i18n.t('account:authMethods.firstParty')
  }
  if (raw === 'bedrock') return 'AWS Bedrock'
  if (raw === 'vertex') return 'Google Vertex AI'
  if (raw === 'apiKey') return 'API Key'
  return raw
}
function prettySubscription(raw: string | null): string {
  if (!raw) return '-'
  if (raw === 'max') return 'Claude Max'
  if (raw === 'pro') return 'Claude Pro'
  if (raw === 'team') return 'Claude Team'
  if (raw === 'enterprise') return 'Claude Enterprise'
  if (raw === 'free') return 'Free'
  return raw
}

// Mirrors the Rust `PreflightResult` enum 1:1. Tagged on `kind` so the
// modal can switch on it without a second round-trip. See _plans/
// 2026-05-16-glyph-isolated-auth.md "Preflight check" matrix for the
// definitive list of variants and what UI each one renders.
type PreflightResult =
  | { kind: 'ok'; version: string }
  | { kind: 'claude_not_installed' }
  | { kind: 'claude_too_old'; found: string; min: string }
  | { kind: 'claude_version_unparseable'; raw: string }
  | { kind: 'claude_shim_unsupported'; detail: string }
  | { kind: 'platform_unsupported'; os: string }

// Wraps a Latin-script value in U+2068 FIRST STRONG ISOLATE … U+2069 POP
// DIRECTIONAL ISOLATE so it renders left-to-right inside a Hebrew (RTL)
// sentence without bidi-reordering surrounding text. The Contrarian on
// the LLM Council flagged this specifically: real incidents have
// happened where a Hebrew "signing out of <email>" prompt displayed the
// wrong account because the email reordered against the surrounding
// label. We pay one extra character on each side to make that
// impossible. Returns '' for nullish input so it composes safely.
function wrapLtr(text: string | null | undefined): string {
  if (text == null) return ''
  if (text === '') return ''
  return '⁨' + text + '⁩'
}

// Hebrew copy for each non-ok preflight variant. Kept here (not inline)
// so a copy review can scan one block. Council fix A: every string must
// read like a real Hebrew sentence, no machine translation, no scaring
// laymen with "your account" / "your machine" wording.
function preflightCopy(
  p: PreflightResult,
  tr: (key: string, opts?: Record<string, unknown>) => string,
): {
  title: string
  body: string
  cta: string | null
  ctaUrl: string | null
} {
  switch (p.kind) {
    case 'ok':
      return { title: tr('account:install.ok.title'), body: '', cta: null, ctaUrl: null }
    case 'claude_not_installed':
      return {
        title: tr('account:install.missing.title'),
        body: tr('account:install.missing.body'),
        cta: tr('account:install.missing.cta'),
        ctaUrl: 'https://claude.com/download',
      }
    case 'claude_too_old':
      return {
        title: tr('account:install.outdated.title'),
        body: tr('account:install.outdated.body', {
          found: wrapLtr(p.found),
          min: wrapLtr(p.min),
        }),
        cta: tr('account:install.outdated.cta'),
        ctaUrl: 'https://claude.com/download',
      }
    case 'claude_version_unparseable':
      return {
        title: tr('account:install.unparseable.title'),
        body: tr('account:install.unparseable.body', { raw: wrapLtr(p.raw) }),
        cta: null,
        ctaUrl: null,
      }
    case 'claude_shim_unsupported':
      return {
        title: tr('account:install.mismatch.title'),
        body: p.detail,
        cta: null,
        ctaUrl: null,
      }
    case 'platform_unsupported':
      return {
        title: tr('account:install.unsupportedOs.title'),
        body: tr('account:install.unsupportedOs.body', { os: wrapLtr(p.os) }),
        cta: null,
        ctaUrl: null,
      }
  }
}

interface AccountModalAccount {
  id: string
  label: string
  color: string
  lastKnown: {
    email?: string | null
    org?: string | null
    subscription?: string | null
    authMethod?: string | null
    loggedIn?: boolean | null
  }
}
interface AccountModalProps {
  onClose: () => void
  // The account bound to the CURRENT chat session — what the user is
  // looking at when they click the bell icon. Null when no session is
  // active or accounts.json is empty.
  activeAccountId: string | null
  // Mirror of accountsFile.accounts so the modal can look up the
  // active account's label/color/lastKnown without an extra backend
  // round-trip on every open. Passed from App where accountsFile lives.
  accounts: AccountModalAccount[]
  // Usage scoped to the current session's account (sum across every
  // session + archived session whose accountId matches activeAccountId).
  // Computed at the call site; the modal just displays.
  accountCost: number
  accountTokens: TokenUsage
  accountSessionCount: number
  // Opens Settings > Accounts pane (deep-link). Used for "Manage all
  // accounts" — the modal's only management affordance. Add/remove/
  // login/logout/recolor all live in Settings now; this modal is a
  // read-only snapshot.
  onOpenAccountsSettings: () => void
}

// Account modal — v0.6 rewrite.
//
// The original v0.3 surface owned the full sign-in flow (preflight,
// login, logout, switch, OAuth URL display, 5-min timeout). With v0.5
// shipping the Settings > Accounts pane and v0.6 closing the last
// isolation gap, account MANAGEMENT lives in one place (Settings). This
// modal is the bell-icon snapshot: "who am I right now and how much
// have I spent?"
//
// Content:
//   • CURRENT SESSION: colored dot + label + email/org/subscription
//     (read from accountsFile.lastKnown — no extra backend roundtrip).
//   • "Manage all accounts" button — deep-links to Settings > Accounts.
//   • USAGE (scoped to this account): cost + tokens + session count
//     across every session whose accountId matches activeAccountId.
//   • Footer: "Manage usage on claude.ai" external link (unchanged).
//
// Preflight failure (claude not installed / too old / shim broken)
// still surfaces here — it's still the right "your install is broken"
// real estate. The login/logout/switch buttons are gone.
function AccountModal({
  onClose,
  activeAccountId,
  accounts,
  accountCost,
  accountTokens,
  accountSessionCount,
  onOpenAccountsSettings,
}: AccountModalProps) {
  const { t: tr } = useTranslation(['account', 'common'])
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)

  // Preflight on mount (still useful — "claude not installed" / too
  // old surfaces here too). Per-account status comes from accountsFile
  // (cached via App's listener); no extra fetch needed.
  useEffect(() => {
    void (async () => {
      try {
        const p = await invoke<PreflightResult>('glyph_auth_preflight')
        setPreflight(p)
      } catch (e) {
        console.warn('[glyph account] modal preflight failed', e)
        setPreflight(null)
      }
    })()
  }, [])

  // Re-fetch the active account's auth status. Updates accountsFile
  // server-side; App.tsx listens on glyph:accounts-changed and
  // refreshes the `accounts` prop the modal reads from.
  const refresh = useCallback(async () => {
    if (!activeAccountId) return
    setRefreshing(true)
    setRefreshError(null)
    try {
      await invoke('glyph_refresh_account_status', { accountId: activeAccountId })
      await emit('glyph:accounts-changed', {})
    } catch (e) {
      console.error('[glyph account] modal refresh failed', e)
      setRefreshError(String(e))
    } finally {
      setRefreshing(false)
    }
  }, [activeAccountId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const account = activeAccountId
    ? accounts.find((a) => a.id === activeAccountId) ?? null
    : null
  const tokensSum =
    accountTokens.input +
    accountTokens.output +
    accountTokens.cacheRead +
    accountTokens.cacheCreation
  const preflightOk = preflight?.kind === 'ok'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src="/logo-text-light.png"
              alt="Glyph"
              draggable={false}
              className="h-8 w-auto block dark:hidden select-none"
            />
            <img
              src="/logo-text-dark.png"
              alt="Glyph"
              draggable={false}
              className="h-8 w-auto hidden dark:block select-none"
            />
            <span className="text-fg-3" aria-hidden>·</span>
            <h2 className="text-lg font-semibold text-fg-1">{tr('account:title')}</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void refresh()}
              className="text-fg-3 hover:text-fg-1 text-sm px-2 py-1 rounded hover:bg-surface-2 disabled:opacity-40"
              title={tr('account:refresh')}
              aria-label={tr('account:refresh')}
              disabled={refreshing || !activeAccountId}
            >
              ↻
            </button>
            <button
              onClick={onClose}
              className="text-fg-3 hover:text-fg-1 text-xl leading-none"
              aria-label={tr('common:close')}
            >
              ×
            </button>
          </div>
        </div>

        <div className="px-6 py-4 space-y-5 text-sm">
          {/* Preflight loading */}
          {!preflight && (
            <div className="text-fg-3 text-xs">{tr('account:checking')}</div>
          )}

          {/* Preflight failure (claude not installed / too old / shim broken) */}
          {preflight && preflight.kind !== 'ok' && (() => {
            const tx = tr as unknown as (k: string, o?: Record<string, unknown>) => string
            const copy = preflightCopy(preflight, tx)
            return (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2">
                <div className="font-semibold text-amber-900 text-sm">⚠️ {copy.title}</div>
                <div className="text-amber-800 text-xs leading-relaxed">{copy.body}</div>
                {copy.cta && copy.ctaUrl && (
                  <button
                    onClick={() => void openExternal(copy.ctaUrl, 'preflight-cta')}
                    className="text-xs px-3 py-1.5 rounded bg-amber-600 text-white hover:bg-amber-700"
                  >
                    {copy.cta} ↗
                  </button>
                )}
              </div>
            )
          })()}

          {refreshError && (
            <div className="text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2 text-xs">
              {refreshError}
            </div>
          )}

          {/* Empty state: no accounts configured */}
          {preflightOk && accounts.length === 0 && (
            <div className="space-y-3">
              <p className="text-fg-2 text-sm">{tr('account:noAccountsEmpty')}</p>
              <button
                onClick={onOpenAccountsSettings}
                className="w-full text-center text-sm px-3 py-2 rounded bg-fg-1 text-white hover:bg-fg-1"
              >
                {tr('account:manageAllAccounts')}
              </button>
            </div>
          )}

          {/* CURRENT SESSION */}
          {preflightOk && accounts.length > 0 && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-2 mb-2">
                {tr('account:currentSession')}
              </h3>
              {!account ? (
                <div className="text-fg-2 text-xs">
                  {tr('account:noAccountBound')}
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 mb-3">
                    <span
                      className="inline-block w-3 h-3 rounded-full shrink-0"
                      style={{
                        backgroundColor: account.color,
                        boxShadow: '0 0 0 1px rgba(0,0,0,0.1)',
                      }}
                      aria-hidden
                    />
                    <span className="text-sm font-semibold text-fg-1" dir="auto">
                      {account.label}
                    </span>
                  </div>
                  <dl className="space-y-1.5">
                    <Row
                      label={tr('account:authMethod')}
                      value={prettyAuthMethod(account.lastKnown.authMethod ?? null, (k) => tr(k as never))}
                    />
                    <Row
                      label={tr('account:email')}
                      value={wrapLtr(account.lastKnown.email ?? null) || '-'}
                      ltr
                    />
                    <Row
                      label={tr('account:organization')}
                      value={wrapLtr(account.lastKnown.org ?? null) || '-'}
                    />
                    <Row
                      label={tr('account:subscription')}
                      value={prettySubscription(account.lastKnown.subscription ?? null)}
                    />
                  </dl>
                </>
              )}
              <button
                onClick={onOpenAccountsSettings}
                className="mt-4 w-full text-center text-xs px-3 py-2 rounded border border-strong hover:bg-surface-1"
              >
                {tr('account:manageAllAccounts')} →
              </button>
            </section>
          )}

          {/* USAGE — scoped to the active account */}
          {preflightOk && account && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-2 mb-2">
                {tr('account:usageSectionScoped', { label: account.label })}
              </h3>
              <dl className="space-y-1.5">
                <Row label={tr('account:sessionsCount')} value={accountSessionCount.toString()} />
                <Row label={tr('account:totalCost')} value={`$${accountCost.toFixed(4)}`} ltr />
                <Row label={tr('account:totalTokens')} value={formatTokens(tokensSum)} ltr />
              </dl>
            </section>
          )}
        </div>

        <div className="px-6 py-3 border-t border-default bg-surface-1 text-xs">
          <a
            href="https://claude.ai/settings/usage"
            onClick={(e) => {
              e.preventDefault()
              void openExternal('https://claude.ai/settings/usage', 'account-usage')
            }}
            className="text-blue-600 hover:underline cursor-pointer"
          >
            {tr('account:manageUsage')}
          </a>
        </div>
      </div>
    </div>
  )
}

// Small key/value row used inside the AccountModal sections. `ltr` flips the
// value's direction for tokens like email addresses or amounts that should
// read left-to-right inside the RTL layout.
function Row({ label, value, ltr }: { label: string; value: string; ltr?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-fg-2 text-xs">{label}</dt>
      <dd className="text-fg-1 font-medium" dir={ltr ? 'ltr' : 'auto'}>
        {value}
      </dd>
    </div>
  )
}

// AboutModal: minimal "what is this app" surface opened from the logo's
// right-click menu. Shows the live bundle version (via Tauri's getVersion),
// license, copyright, and a GitHub link. Stays intentionally small - the
// settings modal is the place for anything configurable.
interface AboutModalProps {
  onClose: () => void
}

function AboutModal({ onClose }: AboutModalProps) {
  const { t: tr } = useTranslation('chrome')
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void getAppVersion()
      .then((v) => {
        if (cancelled) return
        console.info('[glyph about] version loaded', { version: v })
        setVersion(v)
      })
      .catch((e) => {
        console.error('[glyph about] getVersion failed', e)
        if (!cancelled) setVersion('—')
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const githubUrl = 'https://github.com/kritix-ops/Glyph'
  const kritixUrl = 'https://www.kritix.io'

  // Note on dark mode: this project overrides Tailwind's --color-white /
  // --color-gray-* variables under .dark instead of using `dark:` variants
  // (see index.css). So plain `bg-surface-0` and `text-fg-1` auto-flip;
  // adding `dark:bg-fg-1` would actually break dark mode here because
  // --color-gray-900 resolves to near-white when .dark is set. The only
  // explicit-color spot is the logo backplate (must stay white in both
  // modes for the dark wordmark to remain legible).
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="max-w-sm w-full bg-surface-0 rounded-2xl shadow-2xl border border-default overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-default flex items-center justify-between">
          <h2 className="text-lg font-semibold text-fg-1">
            {tr('about.title')}
          </h2>
          <button
            onClick={() => {
              console.info('[glyph about] close', { source: 'x' })
              onClose()
            }}
            className="text-fg-3 hover:text-fg-1 text-xl leading-none"
            aria-label={tr('about.closeAria')}
          >
            ×
          </button>
        </div>

        <div className="px-6 py-5 flex flex-col items-center gap-3">
          {/* Always-white backplate. Uses literal-color utilities (bg-[#fff]
              / ring-black) so the variable flip doesn't touch them - the
              dark Glyph wordmark needs a light surface in both themes. */}
          <div className="rounded-lg bg-[#ffffff] px-4 py-2 ring-1 ring-black/5">
            <img
              src="/logo-text-light.png"
              alt="Glyph"
              draggable={false}
              className="h-10 w-auto block select-none"
            />
          </div>
          <p className="text-xs text-fg-2 text-center leading-relaxed">
            {tr('about.tagline')}
          </p>
        </div>

        <dl className="px-6 pb-4 space-y-2 text-sm">
          {/* Inlined instead of the shared Row helper so we control the
              variable-flip behavior directly here. */}
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-fg-2 text-xs">{tr('about.versionLabel')}</dt>
            <dd className="text-fg-1 font-medium" dir="ltr">
              {version ?? '…'}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-fg-2 text-xs">{tr('about.licenseLabel')}</dt>
            <dd className="text-fg-1 font-medium" dir="ltr">
              {tr('about.licenseValue')}
            </dd>
          </div>
        </dl>

        <div className="px-6 pb-4 text-[11px] text-fg-2 text-center" dir="ltr">
          <button
            type="button"
            onClick={() => {
              console.info('[glyph about] open kritix', { url: kritixUrl })
              void openUrl(kritixUrl)
            }}
            className="hover:text-fg-1 hover:underline transition-colors"
          >
            {tr('about.copyright')}
          </button>
        </div>

        <div className="px-6 py-3 border-t border-default bg-surface-1 flex justify-center">
          <button
            onClick={() => {
              console.info('[glyph about] open github', { url: githubUrl })
              void openUrl(githubUrl)
            }}
            className="text-xs px-4 py-1.5 rounded-lg border border-strong bg-surface-0 text-fg-1 hover:bg-surface-2 transition-colors"
          >
            {tr('about.viewOnGithub')}
          </button>
        </div>
      </div>
    </div>
  )
}

interface BypassConfirmModalProps {
  onConfirm: () => void
  onCancel: () => void
}

function BypassConfirmModal({ onConfirm, onCancel }: BypassConfirmModalProps) {
  const { t: tr } = useTranslation('modals')
  const [text, setText] = useState('')
  const required = 'ENABLE BYPASS'
  const matches = text === required

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter' && matches) onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [matches, onCancel, onConfirm])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        dir="rtl"
        className="max-w-md w-full bg-surface-0 rounded-2xl shadow-2xl border-2 border-red-500 overflow-hidden"
      >
        <div className="bg-red-50 px-6 py-4 border-b border-red-200">
          <h2 className="text-lg font-semibold text-red-700 flex items-center gap-2">
            <span>⚠️</span>
            <span>{tr('bypass.title')}</span>
          </h2>
        </div>
        <div className="px-6 py-4 space-y-3 text-sm text-fg-1">
          <p>
            {tr('bypass.body1')}
          </p>
          <p>{tr('bypass.body2')}</p>
          <div
            dir="ltr"
            className="font-mono bg-fg-1 text-surface-0 px-3 py-2 rounded text-center font-semibold tracking-wider"
          >
            {required}
          </div>
          <input
            type="text"
            dir="ltr"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full rounded-lg border-2 border-strong px-3 py-2 font-mono focus:border-red-500 focus:outline-none"
            placeholder={tr('bypass.placeholder')}
            autoFocus
          />
        </div>
        <div className="bg-surface-1 px-6 py-3 flex gap-2 justify-end border-t border-default">
          <button
            onClick={onCancel}
            className="px-4 py-2 rounded-lg text-fg-1 hover:bg-surface-3"
          >
            {tr('bypass.cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={!matches}
            className="px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:bg-border-strong disabled:text-fg-2 disabled:cursor-not-allowed"
          >
            {tr('bypass.confirm')}
          </button>
        </div>
      </div>
    </div>
  )
}

// Transient PTY modal (Phase 2.5): spawns an arbitrary command in a real PTY
// inside a modal, lets the user interact, and auto-closes when the process
// exits. Used for the handful of slash commands that genuinely need an
// interactive REPL (currently /login, /rewind - both planned, not yet wired).
//
// This replaces the previous session-level RawCliView. The old per-tab
// Chat ↔ Raw CLI toggle was the wrong design: it made Glyph "two apps in
// one." The right model is "claude in the background, Glyph wraps with its
// own UI" - and for the 2 commands where real REPL state is unavoidable,
// the terminal pops up briefly, does its job, and disappears.
//
// Generic on purpose: takes command + args directly so callers compose
// whatever they need (e.g. `claude auth login`, `claude /rewind`, etc.).
interface TransientPtyModalProps {
  title: string
  command: string
  args: string[]
  cwd: string | null
  onClose: () => void
  // Fires when the spawned process exits with code 0. Lets callers refresh
  // app state on success (e.g., after /login, re-fetch the Account panel).
  onSuccess?: () => void
}

function TransientPtyModal({
  title,
  command,
  args,
  cwd,
  onClose,
  onSuccess,
}: TransientPtyModalProps) {
  const { t: tr } = useTranslation('modals')
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Track exit state on the modal so we can show a "done - close" hint
  // without forcing the user out if they want to read final output.
  const [exited, setExited] = useState<{ code: number } | null>(null)

  // Esc closes the modal (also kills the PTY via the cleanup path).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const term = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "Menlo, Monaco, Consolas, 'Courier New', monospace",
      scrollback: 5000,
      theme: {
        background: '#0a0a0f',
        foreground: '#e5e5e5',
        cursor: '#e5e5e5',
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(container)
    fit.fit()
    term.focus()

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pty: any
    try {
      pty = ptySpawn(command, args, {
        cols: term.cols,
        rows: term.rows,
        cwd: cwd || undefined,
        env: { TERM: 'xterm-256color' },
      })
    } catch (err) {
      term.write(
        `\r\n\x1b[31mFailed to spawn ${command}: ${String(err)}\x1b[0m\r\n`
      )
      return () => {
        try {
          term.dispose()
        } catch {
          // already gone
        }
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dataDisp = pty.onData((data: any) => term.write(data))
    const inputDisp = term.onData((data) => pty.write(data))
    const resizeDisp = term.onResize(({ cols, rows }) => {
      try {
        pty.resize(cols, rows)
      } catch {
        // pty may already be dead; harmless
      }
    })
    const exitDisp = pty.onExit(({ exitCode }: { exitCode: number }) => {
      term.write(
        `\r\n\x1b[33m[${command} exited with code ${exitCode}]\x1b[0m\r\n`
      )
      setExited({ code: exitCode })
      if (exitCode === 0 && onSuccess) onSuccess()
    })

    const onWindowResize = () => {
      try {
        fit.fit()
      } catch {
        // container removed during resize race
      }
    }
    window.addEventListener('resize', onWindowResize)

    return () => {
      window.removeEventListener('resize', onWindowResize)
      try {
        dataDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        inputDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        resizeDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        exitDisp?.dispose?.()
      } catch { /* noop */ }
      try {
        pty?.kill?.()
      } catch { /* noop */ }
      try {
        term.dispose()
      } catch { /* noop */ }
    }
    // Empty deps - fresh PTY + terminal per mount. Caller controls remount
    // via the conditional render at the modal's open/close state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        dir="ltr"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl h-[70vh] bg-[#0a0a0f] rounded-2xl shadow-2xl border border-strong overflow-hidden flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-2 border-b border-strong bg-fg-1">
          <h2 className="text-sm font-semibold text-surface-0 font-mono">
            {title}
          </h2>
          <div className="flex items-center gap-2">
            {exited && (
              <span
                className={`text-xs font-mono ${
                  exited.code === 0 ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                exited {exited.code}
              </span>
            )}
            <button
              onClick={onClose}
              className="text-fg-3 hover:text-surface-0 text-xl leading-none px-1"
              aria-label={tr('pty.closeAria')}
              title="Esc"
            >
              ×
            </button>
          </div>
        </div>
        <div ref={containerRef} className="flex-1 min-h-0 p-2" />
      </div>
    </div>
  )
}

interface ToolbarProps {
  session: Session
  onModelChange: (value: string | null) => void
  onPermissionChange: (value: PermissionMode) => void
  onEffortChange: (value: Effort | null) => void
  onClearAgent: () => void
  onTogglePinAgent: () => void
  // Phase 0.5 PR4 chunks 3+4 — TWO account pickers in the toolbar,
  // visually distinguished by label so users immediately understand
  // the scope:
  //   * Left chip:  "New tabs:" — controls the WINDOW's default; new
  //                 tabs opened in this window inherit it.
  //   * Right chip: "This chat:" — controls the CURRENT session's
  //                 account; clicking switches in-place (drops
  //                 claudeSessionId); right-click branches into a
  //                 new tab on the picked account, preserving the
  //                 composer draft.
  // The right chip replaces the old token/cost display (already shown
  // in the top status line — no point repeating it here).
  accounts: Array<{ id: string; label: string; color: string }>
  windowAccountId: string | null
  onSetWindowAccount: (accountId: string) => void
  onSwitchSessionAccount: (accountId: string) => void
  onOpenNewTabWithAccount: (accountId: string) => void
  onOpenAccountsSettings: () => void
  onOpenContextMenu: (
    e: React.MouseEvent,
    items: ContextMenuItem[],
    source: string,
  ) => void
}

function Toolbar({
  session,
  onModelChange,
  onPermissionChange,
  onEffortChange,
  onClearAgent,
  onTogglePinAgent,
  accounts,
  windowAccountId,
  onSetWindowAccount,
  onSwitchSessionAccount,
  onOpenNewTabWithAccount,
  onOpenAccountsSettings,
  onOpenContextMenu,
}: ToolbarProps) {
  const { t: tr } = useTranslation(['chat', 'common', 'modals'])
  const isBypass = session.permissionMode === 'bypassPermissions'
  const windowAccount =
    windowAccountId != null
      ? accounts.find((a) => a.id === windowAccountId) ?? null
      : null
  const sessionAccount = session.accountId
    ? accounts.find((a) => a.id === session.accountId) ?? null
    : null
  return (
    // Direction inherits from <html dir>; chrome flips with UI language.
    <div className="border-t border-default bg-surface-1 px-4 py-2 text-sm">
      {/* Two-section toolbar laid out for clarity:
       *   1. Top strip: account context (paired chips with a thin
       *      divider line below). Smaller, muted styling reads as
       *      "identity" rather than "controls". Hidden entirely
       *      when no accounts exist.
       *   2. Main row: session controls (Model / Mode / Effort)
       *      flow across the inner rail with even spacing.
       *   3. Agent pill: when an agent is active, gets its own
       *      row below the main row (rendered further down).
       *  Hebrew labels include the English term in parentheses
       *  (e.g. "מודל (Model)") so technical terms stay discoverable
       *  for English-trained developers. */}
      <div className="mx-auto max-w-5xl">
      {/* Top strip: account context. Session chip first (the active
       *  account, primary), then a thin dot separator, then the
       *  window-default chip (secondary: what new tabs inherit).
       *  In RTL the session chip lands on the right (first read
       *  position); in LTR on the left. Both directions put the
       *  most-important chip in the user's natural first-look spot. */}
      {accounts.length > 0 && (
        <div className="flex items-center gap-2.5 pb-2 mb-2 border-b border-default">
          <button
            type="button"
            onClick={(e) => {
              // SESSION-account chip: THIS SESSION's account. Click → switch in
              // place (drops claudeSessionId; React-side history visible,
              // claude server-side resets). Right-click → branch into a
              // new tab on a chosen account (preserves composer draft +
              // model/mode/effort). Paired with the window-account chip
              // via a thin dot separator. Together they form the
              // toolbar's "account context" strip.
              const items: ContextMenuItem[] = []
              for (const a of accounts) {
                const isActive = a.id === session.accountId
                items.push({
                  id: `sessacct-switch-${a.id}`,
                  label: isActive
                    ? `✓ ${a.label}`
                    : tr('chat:pill.switchTo', { label: a.label }),
                  action: isActive ? () => {} : () => onSwitchSessionAccount(a.id),
                  enabled: !isActive,
                })
              }
              items.push({ kind: 'separator' })
              for (const a of accounts) {
                items.push({
                  id: `sessacct-newtab-${a.id}`,
                  label: tr('chat:pill.newTabWith', { label: a.label }),
                  action: () => onOpenNewTabWithAccount(a.id),
                })
              }
              onOpenContextMenu(e, items, 'toolbar-account-session')
            }}
            onContextMenu={(e) => {
              const items: ContextMenuItem[] = []
              for (const a of accounts) {
                items.push({
                  id: `sessacct-newtab-rc-${a.id}`,
                  label: tr('chat:pill.newTabWith', { label: a.label }),
                  action: () => onOpenNewTabWithAccount(a.id),
                })
              }
              onOpenContextMenu(e, items, 'toolbar-account-session-rc')
            }}
            className="flex items-center gap-1.5 text-fg-2 hover:text-fg-1 px-2 py-1 rounded hover:bg-surface-0 border border-transparent hover:border-strong"
            title={tr('chat:toolbar.sessionAccountTitle', {
              label: sessionAccount?.label ?? '—',
            })}
          >
            <span className="text-[10px] uppercase tracking-wider opacity-60 shrink-0">
              {tr('chat:toolbar.sessionAccountLabel')}
            </span>
            <span
              className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: sessionAccount?.color ?? '#9ca3af' }}
              aria-hidden
            />
            <span className="text-[11px] whitespace-nowrap" dir="auto">
              {sessionAccount?.label ?? tr('chat:toolbar.accountNone')}
            </span>
            <span className="text-[10px] opacity-50">▾</span>
          </button>
          {/* Thin dot separator. Purely visual grouping, not a control. */}
          <span
            className="text-fg-3 select-none text-xs leading-none"
            aria-hidden
          >
            ·
          </span>
          <button
            type="button"
            onClick={(e) => {
              // WINDOW-account chip: WINDOW default. Selecting here changes
              // which account NEW tabs in this window will inherit. Does
              // NOT touch the currently-open session (that's the session
              // chip to its start-side).
              const items: ContextMenuItem[] = []
              for (const a of accounts) {
                const isActive = a.id === windowAccountId
                items.push({
                  id: `winacct-${a.id}`,
                  label: isActive ? `✓ ${a.label}` : a.label,
                  action: isActive ? () => {} : () => onSetWindowAccount(a.id),
                  enabled: !isActive,
                })
              }
              items.push({ kind: 'separator' })
              items.push({
                id: 'manage-accounts',
                label: tr('chat:toolbar.manageAccounts'),
                action: onOpenAccountsSettings,
              })
              onOpenContextMenu(e, items, 'toolbar-account-window')
            }}
            className="flex items-center gap-1.5 text-fg-2 hover:text-fg-1 px-2 py-1 rounded hover:bg-surface-0 border border-transparent hover:border-strong"
            title={tr('chat:toolbar.windowAccountTitle', {
              label: windowAccount?.label ?? '—',
            })}
          >
            <span className="text-[10px] uppercase tracking-wider opacity-60 shrink-0">
              {tr('chat:toolbar.windowAccountLabel')}
            </span>
            <span
              className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: windowAccount?.color ?? '#9ca3af' }}
              aria-hidden
            />
            <span className="text-[11px] whitespace-nowrap" dir="auto">
              {windowAccount?.label ?? tr('chat:toolbar.accountNone')}
            </span>
            <span className="text-[10px] opacity-50">▾</span>
          </button>
        </div>
      )}
      {/* Main row: session controls. Model / Mode / Effort sit on a
       *  single line; flex-wrap is the narrow-window fallback. Wider
       *  gap-x-6 (vs the chip strip's 2.5) gives each picker breathing
       *  room and reinforces that these are the toolbar's "primary"
       *  controls. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 w-full">
      <label className="flex items-center gap-1.5 text-fg-2">
        <span className="text-[11px] shrink-0 whitespace-nowrap">{tr('chat:toolbar.model')}</span>
        <select
          value={session.selectedModel ?? ''}
          onChange={(e) => onModelChange(e.target.value || null)}
          className="w-auto bg-surface-0 border border-strong rounded-lg px-2 py-1 text-xs font-mono focus:border-blue-500 focus:outline-none"
          title={
            modelChoices().find((c) => c.value === (session.selectedModel ?? ''))?.label
          }
        >
          {modelChoices().map((c) => (
            <option key={c.value} value={c.value}>
              {/* Only the synthetic "default" option translates; real
                  model names (Opus, Sonnet, Haiku…) stay as-is. */}
              {c.value === '' ? tr('chat:toolbar.modelDefault') : c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-fg-2">
        <span className="text-[11px] shrink-0 whitespace-nowrap">{tr('chat:toolbar.mode')}</span>
        <select
          value={session.permissionMode}
          onChange={(e) => onPermissionChange(e.target.value as PermissionMode)}
          className={`w-auto bg-surface-0 border rounded-lg px-2 py-1 text-xs focus:outline-none ${
            isBypass
              ? 'border-red-500 text-red-700 focus:border-red-600'
              : 'border-strong focus:border-blue-500'
          }`}
          title={
            permissionChoices().find((c) => c.value === session.permissionMode)
              ?.description
          }
        >
          {permissionChoices().map((c) => {
            const labelKey =
              c.value === 'default'
                ? 'chat:toolbar.permAsk'
                : c.value === 'acceptEdits'
                ? 'chat:toolbar.permAcceptEdits'
                : c.value === 'plan'
                ? 'chat:toolbar.permPlan'
                : c.value === 'auto'
                ? 'chat:toolbar.permAuto'
                : 'chat:toolbar.permBypass'
            return (
              <option key={c.value} value={c.value}>
                {c.icon} {tr(labelKey)}
              </option>
            )
          })}
        </select>
      </label>
      {/* Bypass-mode revert pill. Replaces the previous full-width red
       *  banner above the toolbar: the Mode select already turns red
       *  when bypass is on, and tabs carry a ⚠ + red top-stripe, so a
       *  loud banner was redundant noise. This slim pill keeps the
       *  one-click "back to Default" affordance discoverable without
       *  hijacking the chat. */}
      {isBypass && (
        <button
          type="button"
          onClick={() => {
            console.info('[bypass pill] revert clicked', { sessionUid: session.uid })
            onPermissionChange('default')
          }}
          title={tr('modals:bypass.pillTitle')}
          className="inline-flex items-center gap-1 rounded-full border border-red-500 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800 px-2 py-0.5 text-xs leading-none transition-colors"
        >
          <span aria-hidden>⚠</span>
          <span>{tr('modals:bypass.pillLabel')}</span>
          <span className="opacity-50">·</span>
          <span className="underline">{tr('modals:bypass.pillRevert')}</span>
        </button>
      )}
      <label className="flex items-center gap-1.5 text-fg-2">
        <span className="text-[11px] shrink-0 whitespace-nowrap">{tr('chat:toolbar.effort')}</span>
        <select
          value={session.effort ?? ''}
          onChange={(e) =>
            onEffortChange((e.target.value || null) as Effort | null)
          }
          className="w-auto bg-surface-0 border border-strong rounded-lg px-2 py-1 text-xs font-mono focus:border-blue-500 focus:outline-none"
          title={tr('chat:toolbar.effortTitle')}
        >
          {effortChoices().map((c) => {
            const labelKey =
              c.value === null
                ? 'chat:toolbar.effortDefault'
                : c.value === 'low'
                ? 'chat:toolbar.effortLow'
                : c.value === 'medium'
                ? 'chat:toolbar.effortMedium'
                : c.value === 'high'
                ? 'chat:toolbar.effortHigh'
                : c.value === 'xhigh'
                ? 'chat:toolbar.effortXHigh'
                : 'chat:toolbar.effortMax'
            return (
              <option key={c.value ?? 'default'} value={c.value ?? ''}>
                {tr(labelKey)}
              </option>
            )
          })}
        </select>
      </label>
      </div>
      {session.selectedAgent && (() => {
        const info = AGENT_INFO[session.selectedAgent]
        const parts: string[] = [
          info?.description ?? 'Custom subagent (no metadata available).',
        ]
        if (info?.model) parts.push(`Model: ${info.model}`)
        if (info?.caveat) parts.push(`⚠ ${info.caveat}`)
        parts.push(
          session.agentPinned
            ? 'Pinned: stays active across turns. Click 📌 to unpin.'
            : 'Per-turn: clears after the next message. Click 📌 to pin.'
        )
        const tooltip = parts.join('\n\n')
        return (
          // mt-2 replaces the gap-2 from the old flex-col parent. Keeps
          // the same vertical spacing between the dropdowns row and the
          // agent pill row now that the parent is a plain block.
          <div className="flex justify-end mt-2">
          <span
            dir="ltr"
            title={tooltip}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs border ${
              info?.caveat
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            <span className="font-mono">
              agent: {session.selectedAgent}
              {info?.model && (
                <span className="opacity-60 font-normal"> · {info.model}</span>
              )}
              {info?.caveat && (
                <span className="ml-1" aria-hidden>
                  ⚠
                </span>
              )}
            </span>
            <button
              onClick={onTogglePinAgent}
              className={`leading-none px-0.5 ${
                session.agentPinned
                  ? 'text-emerald-900'
                  : 'text-emerald-400 hover:text-emerald-700'
              }`}
              title={session.agentPinned ? 'Pinned across turns' : 'Per-turn only'}
              aria-label={session.agentPinned ? 'Unpin agent' : 'Pin agent across turns'}
            >
              📌
            </button>
            <button
              onClick={onClearAgent}
              className="text-emerald-600 hover:text-emerald-900 leading-none px-0.5"
              aria-label={tr('chat:toolbar.clearAgent')}
            >
              ×
            </button>
          </span>
          </div>
        )
      })()}
      </div>
    </div>
  )
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toString()
}

interface StreamingStatusProps {
  startedAt: number | null
  slashCommands: string[]
  liveTokens: TokenUsage | null
  // Active subagent name for this turn, if any. When set we surface it
  // alongside the spinner so the user knows which agent owns the slow turn.
  agent: string | null
}

interface FsEntry {
  name: string
  path: string
  is_dir: boolean
}

// Recursive folder node. Manages its own expanded state and child loading so we
// can lazy-fetch directory contents instead of walking the whole tree up front.
// (Legacy HTML ContextMenu component and its ContextMenuItem type removed
// - every context menu in Glyph now uses Tauri's native Menu API per
// feedback_native_menus.md. Tab, workspace pill, and file-tree menus
// all build MenuItem instances and call Menu.popup() imperatively.)

interface FsContextMenuRequest {
  x: number
  y: number
  // null when the user right-clicked on empty sidebar space (background menu
  // with "new file / new folder / paste / refresh").
  entry: FsEntry | null
}

// Each file/folder click hands the path up to the App which decides what to do
// (single click → open viewer, double-click → insert @path, right-click →
// context menu with rename/move/delete).
// Module-level "in-flight drag" state for internal sidebar drags. Tracks the
// FULL set of paths being dragged so multi-select drag works.
let internalDragSources: string[] = []

// Kept only for the text/plain fallback (dragging into a text input outside
// our handlers still gets a usable string).
const GLYPH_PATH_MIME = 'application/x-glyph-path'

interface NodeCommonProps {
  selection: Set<string>
  onSelect: (path: string, e: React.MouseEvent) => void
  renamingPath: string | null
  onRenameCommit: (entry: FsEntry, newName: string) => void
  onRenameCancel: () => void
}

function FolderNode({
  entry,
  depth,
  onFileClick,
  onContextMenu,
  onMoveInto,
  refreshNonce,
  selection,
  onSelect,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  entry: FsEntry
  depth: number
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onContextMenu: (req: FsContextMenuRequest, e: React.MouseEvent) => void
  onMoveInto: (sourcePaths: string[], folderPath: string) => void
  refreshNonce: number
} & NodeCommonProps) {
  const { t: tr } = useTranslation('modals')
  const [dragOver, setDragOver] = useState(false)
  const isRenaming = renamingPath === entry.path
  const isSelected = selection.has(entry.path)
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<FsEntry[] | null>(null)
  const [loading, setLoading] = useState(false)

  const loadChildren = useCallback(async () => {
    setLoading(true)
    try {
      const list = await invoke<FsEntry[]>('list_directory', { path: entry.path })
      setChildren(list)
    } catch (e) {
      console.error('list_directory failed:', e)
      setChildren([])
    } finally {
      setLoading(false)
    }
  }, [entry.path])

  const toggle = async () => {
    if (!open && children === null) {
      await loadChildren()
    }
    setOpen((o) => !o)
  }

  // When refreshNonce changes, re-fetch our children IF we're open. Closed
  // folders defer the fetch until next expand.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: loadChildren stages state from a Tauri RPC; gated by `open` so closed folders don't refetch until the user expands them.
    if (open) loadChildren()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce])

  return (
    <div dir="ltr">
      <div
        draggable
        onDragStart={(e) => {
          // If this entry is part of the current selection, drag the whole
          // selection. Otherwise drag just this one (and reset selection).
          if (selection.has(entry.path) && selection.size > 1) {
            internalDragSources = Array.from(selection)
          } else {
            internalDragSources = [entry.path]
          }
          e.dataTransfer.setData('text/plain', `@${entry.path}`)
          e.dataTransfer.setData(GLYPH_PATH_MIME, entry.path)
          e.dataTransfer.effectAllowed = 'copyMove'
        }}
        onDragEnd={() => {
          internalDragSources = []
        }}
        onDragOver={(e) => {
          if (internalDragSources.length > 0 && !internalDragSources.includes(entry.path)) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setDragOver(true)
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false)
          if (internalDragSources.length > 0 && !internalDragSources.includes(entry.path)) {
            e.preventDefault()
            onMoveInto(internalDragSources, entry.path)
          }
          internalDragSources = []
        }}
        data-fs-path={entry.path}
        onClick={(e) => {
          if (e.shiftKey || e.ctrlKey || e.metaKey) {
            e.stopPropagation()
            onSelect(entry.path, e)
            return
          }
          onSelect(entry.path, e)
          toggle()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!selection.has(entry.path)) onSelect(entry.path, e)
          onContextMenu({ x: e.clientX, y: e.clientY, entry }, e)
        }}
        className={`flex items-center gap-1 px-1 py-0.5 cursor-pointer rounded text-[13px] font-mono select-none ${
          dragOver
            ? 'bg-blue-200 dark:bg-blue-800/60 ring-1 ring-blue-400'
            : isSelected
            ? 'bg-blue-100 dark:bg-blue-900/50'
            : 'hover:bg-surface-3'
        }`}
        style={{ paddingInlineStart: `${depth * 12 + 4}px` }}
      >
        <span className="text-fg-3 w-3 text-center">{open ? '▾' : '▸'}</span>
        <span>📁</span>
        {isRenaming ? (
          <InlineRenameInput
            initial={entry.name}
            onCommit={(name) => onRenameCommit(entry, name)}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="truncate text-fg-1">{entry.name}</span>
        )}
      </div>
      {open && (
        <div>
          {loading && (
            <div
              className="text-[11px] text-fg-3 px-1 py-0.5"
              style={{ paddingInlineStart: `${(depth + 1) * 12 + 4}px` }}
            >
              {tr('sidebarTree.loading')}
            </div>
          )}
          {children?.map((c) =>
            c.is_dir ? (
              <FolderNode
                key={c.path}
                entry={c}
                depth={depth + 1}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                onMoveInto={onMoveInto}
                refreshNonce={refreshNonce}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            ) : (
              <FileNode
                key={c.path}
                entry={c}
                depth={depth + 1}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            )
          )}
        </div>
      )}
    </div>
  )
}

// Inline rename input shown in place of a file/folder name when the user picks
// "Rename" from the context menu. Commits on Enter or blur, cancels on Escape.
function InlineRenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    // Select the name part up to the file extension so user can quickly retype.
    const dot = initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  const commit = () => {
    const v = value.trim()
    if (!v || v === initial) onCancel()
    else onCommit(v)
  }
  return (
    <input
      ref={ref}
      dir="ltr"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
      onBlur={commit}
      className="flex-1 bg-surface-0 border border-blue-400 rounded px-1 py-0 text-[13px] font-mono outline-none"
    />
  )
}

function FileNode({
  entry,
  depth,
  onFileClick,
  onContextMenu,
  selection,
  onSelect,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  entry: FsEntry
  depth: number
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onContextMenu: (req: FsContextMenuRequest, e: React.MouseEvent) => void
} & NodeCommonProps) {
  const isRenaming = renamingPath === entry.path
  const isSelected = selection.has(entry.path)
  return (
    <div
      dir="ltr"
      draggable={!isRenaming}
      onDragStart={(e) => {
        if (selection.has(entry.path) && selection.size > 1) {
          internalDragSources = Array.from(selection)
        } else {
          internalDragSources = [entry.path]
        }
        e.dataTransfer.setData('text/plain', `@${entry.path}`)
        e.dataTransfer.setData(GLYPH_PATH_MIME, entry.path)
        e.dataTransfer.effectAllowed = 'copyMove'
      }}
      onDragEnd={() => {
        internalDragSources = []
      }}
      data-fs-path={entry.path}
      onClick={(e) => {
        if (isRenaming) return
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          e.stopPropagation()
          onSelect(entry.path, e)
          return
        }
        onSelect(entry.path, e)
        onFileClick(entry.path, 'open')
      }}
      onDoubleClick={() => !isRenaming && onFileClick(entry.path, 'insert')}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!selection.has(entry.path)) onSelect(entry.path, e)
        onContextMenu({ x: e.clientX, y: e.clientY, entry }, e)
      }}
      className={`flex items-center gap-1 px-1 py-0.5 cursor-pointer rounded text-[13px] font-mono select-none ${
        isSelected
          ? 'bg-blue-100 dark:bg-blue-900/50'
          : 'hover:bg-blue-100 dark:hover:bg-blue-900/40'
      }`}
      style={{ paddingInlineStart: `${depth * 12 + 16}px` }}
      title={`Click: open viewer  •  Double-click: insert @${entry.path}  •  Ctrl/Shift+Click: multi-select  •  Right-click: more  •  Drag to folder or composer`}
    >
      <span>📄</span>
      {isRenaming ? (
        <InlineRenameInput
          initial={entry.name}
          onCommit={(name) => onRenameCommit(entry, name)}
          onCancel={onRenameCancel}
        />
      ) : (
        <span className="truncate text-fg-1">{entry.name}</span>
      )}
    </div>
  )
}

// File viewer / editor modal. Opens read-only by default with a path header and
// an "Edit" button to switch to an editable textarea. Save writes via the Rust
// write_file command, Cancel discards local edits.
function FileViewerModal({
  path,
  initialEdit,
  onClose,
  codeViewer,
  resolvedTheme,
  activeCodeMirrorThemeKey,
}: {
  path: string
  initialEdit?: boolean
  onClose: () => void
  // PR-3: user's code-viewer preferences. Optional so callers that
  // haven't been updated still render with sensible defaults.
  codeViewer?: CodeViewerSettings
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
}) {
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
              const cv = codeViewer ?? DEFAULT_CODE_VIEWER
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

function Sidebar({
  cwd,
  entries,
  onFileClick,
  onNewFile,
  onRefresh,
  onContextMenu,
  onMoveInto,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  refreshNonce,
  selection,
  onSelect,
  onClearSelection,
  onSetSelection,
  renamingPath,
  onRenameCommit,
  onRenameCancel,
}: {
  cwd: string | null
  entries: FsEntry[] | null
  onFileClick: (path: string, action: 'insert' | 'open') => void
  onNewFile: () => void
  onRefresh: () => void
  onContextMenu: (req: FsContextMenuRequest, e: React.MouseEvent) => void
  onMoveInto: (sourcePaths: string[], folderPath: string) => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  refreshNonce: number
  onClearSelection: () => void
  // Replace the entire selection with this set (used by rubber-band).
  onSetSelection: (paths: Set<string>) => void
} & NodeCommonProps) {
  const { t: tr } = useTranslation('modals')
  const [rootDragOver, setRootDragOver] = useState(false)
  // Rubber-band rectangle while the user click-drags on the empty list area.
  const [rubber, setRubber] = useState<
    { startX: number; startY: number; currX: number; currY: number; additive: boolean } | null
  >(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // Snapshot of the selection at rubber-band start. Used as the "base" when
  // additive (Shift/Ctrl) so we don't keep accumulating during a single drag.
  const rubberBaseRef = useRef<Set<string>>(new Set())
  // Set true at end of a rubber-band drag so the synthesized click event that
  // follows mouseup doesn't wipe the selection we just made.
  const justRubberbandedRef = useRef(false)

  // Compute which entries intersect the rubber rectangle and apply the
  // selection live. Called on every mousemove during a rubber-band drag.
  const applyRubberSelection = useCallback(
    (
      r: { startX: number; startY: number; currX: number; currY: number; additive: boolean }
    ) => {
      if (!listRef.current) return
      const rect = {
        left: Math.min(r.startX, r.currX),
        right: Math.max(r.startX, r.currX),
        top: Math.min(r.startY, r.currY),
        bottom: Math.max(r.startY, r.currY),
      }
      const next = new Set<string>(r.additive ? Array.from(rubberBaseRef.current) : [])
      const nodes = listRef.current.querySelectorAll('[data-fs-path]')
      nodes.forEach((n) => {
        const b = (n as HTMLElement).getBoundingClientRect()
        if (
          b.right >= rect.left &&
          b.left <= rect.right &&
          b.bottom >= rect.top &&
          b.top <= rect.bottom
        ) {
          const p = n.getAttribute('data-fs-path')
          if (p) next.add(p)
        }
      })
      onSetSelection(next)
    },
    [onSetSelection]
  )

  // Window-level mouse listeners while a rubber-band is active. On every move,
  // update the rectangle AND recompute the selection live so the user sees
  // files highlight as the rectangle sweeps over them.
  useEffect(() => {
    if (!rubber) return
    const onMove = (e: MouseEvent) => {
      setRubber((r) => {
        if (!r) return null
        const next = { ...r, currX: e.clientX, currY: e.clientY }
        // Apply the live selection from the freshly-updated rectangle. We do
        // this in a microtask so we don't trigger setState during setState.
        queueMicrotask(() => applyRubberSelection(next))
        return next
      })
    }
    const onUp = () => {
      justRubberbandedRef.current = true
      setRubber(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [rubber, applyRubberSelection])
  return (
    <aside
      dir="ltr"
      className="w-64 shrink-0 border-e border-default bg-surface-2 flex flex-col text-sm overflow-hidden"
    >
      <div className="border-b border-default bg-surface-0 px-3 py-2 flex items-center justify-between text-xs">
        <div className="font-semibold text-fg-1 truncate" title={cwd ?? ''}>
          {cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : tr('sidebarTree.rootLabel')}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onUndo}
            disabled={!canUndo}
            className="text-fg-3 hover:text-fg-1 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
            title={tr('sidebarTree.undoTitle')}
          >
            ↶
          </button>
          <button
            onClick={onRedo}
            disabled={!canRedo}
            className="text-fg-3 hover:text-fg-1 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
            title={tr('sidebarTree.redoTitle')}
          >
            ↷
          </button>
          <span className="text-fg-3">|</span>
          <button
            onClick={onNewFile}
            className="text-fg-3 hover:text-fg-1 px-1 text-sm leading-none"
            title={tr('sidebarTree.newFileTitle')}
          >
            +
          </button>
          <button
            onClick={onRefresh}
            className="text-fg-3 hover:text-fg-1 px-1"
            title={tr('sidebarTree.refreshTitle')}
          >
            ↻
          </button>
        </div>
      </div>
      <div
        ref={listRef}
        className={`flex-1 overflow-y-auto py-1 relative ${
          rootDragOver ? 'ring-2 ring-blue-300 ring-inset' : ''
        }`}
        onMouseDown={(e) => {
          // Start rubber-band ONLY when clicking on the empty list background
          // with the LEFT button. Right-click on empty space opens the bg menu.
          if (e.target === e.currentTarget && e.button === 0) {
            rubberBaseRef.current = new Set(selection)
            setRubber({
              startX: e.clientX,
              startY: e.clientY,
              currX: e.clientX,
              currY: e.clientY,
              additive: e.ctrlKey || e.metaKey || e.shiftKey,
            })
          }
        }}
        onContextMenu={(e) => {
          // Right-click on empty list background → open the "no entry"
          // background context menu (new file / new folder / paste / refresh).
          if (e.target === e.currentTarget) {
            e.preventDefault()
            onContextMenu({ x: e.clientX, y: e.clientY, entry: null }, e)
          }
        }}
        onClick={(e) => {
          // A click that synthesizes from the end of a rubber-band drag must
          // NOT clear the selection we just built.
          if (justRubberbandedRef.current) {
            justRubberbandedRef.current = false
            return
          }
          if (e.target === e.currentTarget && !rubber) onClearSelection()
        }}
        onDragOver={(e) => {
          if (internalDragSources.length > 0 && cwd) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setRootDragOver(true)
          }
        }}
        onDragLeave={() => setRootDragOver(false)}
        onDrop={(e) => {
          setRootDragOver(false)
          if (internalDragSources.length > 0 && cwd) {
            e.preventDefault()
            onMoveInto(internalDragSources, cwd)
          }
          internalDragSources = []
        }}
      >
        {entries === null ? (
          <div className="text-xs text-fg-3 px-3 py-2">{tr('sidebarTree.loading')}</div>
        ) : entries.length === 0 ? (
          <div className="text-xs text-fg-3 px-3 py-2">{tr('sidebarTree.empty')}</div>
        ) : (
          entries.map((e) =>
            e.is_dir ? (
              <FolderNode
                key={e.path}
                entry={e}
                depth={0}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                onMoveInto={onMoveInto}
                refreshNonce={refreshNonce}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            ) : (
              <FileNode
                key={e.path}
                entry={e}
                depth={0}
                onFileClick={onFileClick}
                onContextMenu={onContextMenu}
                selection={selection}
                onSelect={onSelect}
                renamingPath={renamingPath}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />
            )
          )
        )}
        {rubber && (
          <div
            className="fixed pointer-events-none bg-blue-200/30 border border-blue-400"
            style={{
              left: Math.min(rubber.startX, rubber.currX),
              top: Math.min(rubber.startY, rubber.currY),
              width: Math.abs(rubber.currX - rubber.startX),
              height: Math.abs(rubber.currY - rubber.startY),
            }}
          />
        )}
      </div>
    </aside>
  )
}

// Visible indicator of `!`-shell outputs queued for the next claude prompt.
// Rendered just above the Composer so the auto-prepend behaviour is never
// invisible to the user. The chip shows count + total byte size, hovers
// expand to a list of `$ command` previews, and the × button drops a
// specific entry (sets `includeInPrompt = false`). "ניקוי הכול" clears
// every un-consumed entry in the active session in one go.
//
// Consumed entries (already prepended on a prior turn) are NOT counted -
// the chip shows what WILL ride on the next prompt, not historical state.
interface ShellQueueChipProps {
  pending: Array<{
    id: string
    command: string
    bytes: number
  }>
  onDropEntry: (messageId: string) => void
  onClearAll: () => void
}

function ShellQueueChip({ pending, onDropEntry, onClearAll }: ShellQueueChipProps) {
  const { t: tr } = useTranslation('chat')
  const [open, setOpen] = useState(false)
  if (pending.length === 0) return null
  const totalBytes = pending.reduce((acc, p) => acc + p.bytes, 0)
  const sizeLabel =
    totalBytes < 1024
      ? `${totalBytes} B`
      : totalBytes < 1024 * 1024
      ? `${(totalBytes / 1024).toFixed(1)} KiB`
      : `${(totalBytes / (1024 * 1024)).toFixed(2)} MiB`
  return (
    <div dir="rtl" className="border-t border-amber-200 bg-amber-50 text-amber-900 text-xs">
      <div className="mx-auto max-w-5xl px-4 py-1.5 flex items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-2 hover:text-amber-700"
          title={open ? tr('shellQueue.hideList') : tr('shellQueue.showList')}
        >
          <span className="font-mono">$_</span>
          <span>
            {pending.length} {tr('shellQueue.countSuffix')}
            <span className="text-amber-600"> · {sizeLabel}</span>
          </span>
          <span className="text-amber-500">{open ? '▾' : '▸'}</span>
        </button>
        <button
          type="button"
          onClick={() => {

            console.info('[glyph shell] queue clear-all', { count: pending.length })
            onClearAll()
          }}
          className="ml-auto text-amber-700 hover:text-amber-900 underline-offset-2 hover:underline"
        >
          {tr('shellQueue.clearAll')}
        </button>
      </div>
      {open && (
        <div className="mx-auto max-w-5xl px-4 pb-2 space-y-1">
          {pending.map((p) => (
            <div
              key={p.id}
              className="flex items-center gap-2 bg-surface-0 border border-amber-200 rounded px-2 py-1"
            >
              <span className="font-mono text-fg-1 truncate min-w-0" dir="ltr">
                $ {p.command}
              </span>
              <span className="text-fg-3 shrink-0 font-mono">
                {p.bytes < 1024 ? `${p.bytes} B` : `${(p.bytes / 1024).toFixed(1)} KiB`}
              </span>
              <button
                type="button"
                onClick={() => {
                   
                  console.info('[glyph shell] queue drop', { id: p.id })
                  onDropEntry(p.id)
                }}
                className="shrink-0 text-fg-3 hover:text-red-600 leading-none px-1"
                title={tr('shellQueue.dropTitle')}
                aria-label={tr('shellQueue.dropAria')}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Ctrl+R reverse-search overlay. Live substring filter (case-insensitive)
// across every history entry for the current workspace, ordered most-recent
// first to match bash semantics. Up/Down navigate the filtered list,
// Enter inserts the pick into the active Composer's draft, Esc closes
// without changes. Background click also closes. RTL-aware: input and
// each result row use `dir="auto"` so Hebrew lines render right-to-left
// and Latin lines render left-to-right within the same list.
interface HistorySearchModalProps {
  history: HistoryEntry[]
  onPick: (text: string) => void
  onClose: () => void
}

function HistorySearchModal({ history, onPick, onClose }: HistorySearchModalProps) {
  const { t: tr } = useTranslation('chat')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  // Reversed copy so most-recent appears first. Memoised on `history` so we
  // don't re-allocate the array on every keystroke.
  const reversed = useMemo(() => [...history].reverse(), [history])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return reversed
    return reversed.filter((e) => e.text.toLowerCase().includes(q))
  }, [reversed, query])
  // Reset selection when the filter changes so the highlight never points
  // at an index past the new list length.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: resets cursor to top when the search query changes; setting to 0 is idempotent when it's already 0 so React bails out.
    setSelected(0)
  }, [query])
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  // Keep the selected row in view when keyboard nav pushes past the visible
  // window. Same pattern SlashPalette uses.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const row = list.children[selected] as HTMLElement | undefined
    if (!row) return
    const rTop = row.offsetTop
    const rBot = rTop + row.offsetHeight
    if (rTop < list.scrollTop) list.scrollTop = rTop
    else if (rBot > list.scrollTop + list.clientHeight)
      list.scrollTop = rBot - list.clientHeight
  }, [selected])
  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-start justify-center pt-24"
      onClick={onClose}
    >
      <div
        className="bg-surface-0 rounded-xl shadow-xl border border-default w-full max-w-2xl max-h-[60vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        dir="rtl"
      >
        <div className="px-4 py-2 border-b border-default bg-surface-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-2 text-sm font-medium">
              {tr('historySearch.header')}
            </span>
            <span className="text-fg-3 text-[11px]">
              {tr('historySearch.hint')}
            </span>
          </div>
          <input
            ref={inputRef}
            value={query}
            // Force RTL while empty so the Hebrew placeholder ("הקלד טקסט
            // לסינון…") right-aligns. `dir="auto"` inspects the VALUE
            // only, not the placeholder, so an empty input would resolve
            // to LTR and push the placeholder to the left edge. Switch to
            // "auto" once the user types so mixed-direction queries
            // (e.g. `git status` vs. `שלום`) still align by their actual
            // content. Same workaround the Composer textarea uses for
            // its placeholder.
            dir={query ? 'auto' : 'rtl'}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
                return
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                const pick = filtered[selected]
                if (pick) {
                   
                  console.info('[glyph history] modal pick', {
                    index: selected,
                    preview: pick.text.slice(0, 40),
                  })
                  onPick(pick.text)
                }
                return
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelected((i) => Math.min(filtered.length - 1, i + 1))
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelected((i) => Math.max(0, i - 1))
                return
              }
            }}
            placeholder={tr('historySearch.placeholder')}
            className="mt-2 block w-full rounded border border-strong px-2 py-1 text-sm font-mono focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <div ref={listRef} className="flex-1 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-sm text-fg-2 text-center">
              {history.length === 0
                ? tr('historySearch.emptyHistory')
                : tr('historySearch.emptyMatch')}
            </div>
          ) : (
            filtered.map((entry, i) => {
              const isSelected = i === selected
              const firstLine = entry.text.split('\n')[0]
              const multiLine = entry.text.includes('\n')
              return (
                <button
                  key={`${entry.at}-${i}`}
                  type="button"
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => onPick(entry.text)}
                  className={`block w-full text-right px-4 py-1.5 text-sm font-mono truncate ${
                    isSelected ? 'bg-blue-50 text-fg-1' : 'text-fg-1 hover:bg-surface-1'
                  }`}
                  dir="auto"
                >
                  {firstLine || ' '}
                  {multiLine && <span className="text-fg-3 ms-1">…</span>}
                </button>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

function StreamingStatus({
  startedAt,
  slashCommands,
  liveTokens,
  agent,
}: StreamingStatusProps) {
  if (startedAt == null) return null
  // eslint-disable-next-line react-hooks/purity -- justified: streaming status piggybacks on prop changes (liveTokens ticks) to re-render; computing elapsed from Date.now() at render time matches existing behavior and is monotonic during a stream.
  const elapsed = Math.max(0, (Date.now() - startedAt) / 1000)
  const elapsedDisplay = elapsed < 10 ? elapsed.toFixed(1) : Math.floor(elapsed).toString()
  // Authoritative output count when we have it; else estimate from elapsed time
  // (claude --print only emits usage twice per turn so the real counter jumps in
  // big steps - this estimator fills the gap so the user sees a ticking number).
  const TOKENS_PER_SECOND = 30
  const authoritativeOutput = liveTokens?.output ?? 0
  const estOutput = Math.floor(elapsed * TOKENS_PER_SECOND)
  const outputDisplay = authoritativeOutput > 0 ? authoritativeOutput : estOutput
  const isEstimated = authoritativeOutput === 0
  const tip =
    slashCommands.length > 0
      ? slashCommands[Math.floor(elapsed / 6) % slashCommands.length]
      : null
  return (
    <div
      dir="rtl"
      className="mx-auto max-w-5xl px-3 py-1.5 flex items-center gap-3 text-xs text-fg-2 font-mono"
    >
      <span className="text-amber-500 animate-pulse text-sm">✻</span>
      {agent && (
        <span
          dir="ltr"
          className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5"
          title={AGENT_INFO[agent]?.description ?? 'Custom subagent'}
        >
          {agent}
          {AGENT_INFO[agent]?.model && (
            <span className="text-emerald-500"> · {AGENT_INFO[agent].model}</span>
          )}
        </span>
      )}
      <span dir="ltr">Churned for {elapsedDisplay}s</span>
      <span dir="ltr" className="text-fg-2" title={isEstimated ? 'estimated' : 'exact'}>
        · {isEstimated ? '~' : ''}{formatTokens(outputDisplay)} out
        {liveTokens && liveTokens.input > 0 && (
          <> · {formatTokens(liveTokens.input)} in</>
        )}
        {liveTokens && liveTokens.cacheRead > 0 && (
          <> · {formatTokens(liveTokens.cacheRead)} cached</>
        )}
      </span>
      {tip && (
        <span className="flex items-center gap-1 text-fg-3 truncate min-w-0">
          <span>·</span>
          <span dir="ltr" className="truncate">
            Tip: try <code className="text-fg-1">/{tip}</code>
          </span>
        </span>
      )}
    </div>
  )
}

// In-chat "Claude is thinking…" bubble. Rendered at the bottom of the
// transcript whenever the session is streaming and there's nothing visible
// claude is currently producing — i.e. between user-send and first assistant
// chunk, between an AskUserQuestion submit and claude's next output, after
// a thinking block before text arrives, etc. The bubble auto-disappears
// when an assistant text bubble or a running tool bubble takes over the
// "last message" slot. The persistent StreamingStatus above the composer
// stays for the always-on indicator; this one is the loud visible cue.
function ChatThinkingBubble({ startedAt }: { startedAt: number }) {
  const { t: tr } = useTranslation('chat')
  // Tick every 500ms so the elapsed counter updates without spamming
  // re-renders. setInterval is cheap enough here — the bubble is mounted
  // only while claude is thinking with no other visible output.
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 500)
    return () => clearInterval(id)
  }, [])
  // eslint-disable-next-line react-hooks/purity -- justified: elapsed read from Date.now() at render time, monotonic for a live stream
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
  return (
    <div
      dir={i18n.dir()}
      className="mx-auto max-w-4xl w-full my-2"
      data-testid="chat-thinking-bubble"
    >
      <div className="rounded-2xl border border-amber-200 bg-amber-50/40 px-5 py-3 shadow-sm flex items-center gap-3">
        <span className="flex items-center gap-1.5" aria-hidden>
          <span
            className="inline-block w-2 h-2 rounded-full bg-amber-500 animate-bounce"
            style={{ animationDelay: '0ms' }}
          />
          <span
            className="inline-block w-2 h-2 rounded-full bg-amber-500 animate-bounce"
            style={{ animationDelay: '150ms' }}
          />
          <span
            className="inline-block w-2 h-2 rounded-full bg-amber-500 animate-bounce"
            style={{ animationDelay: '300ms' }}
          />
        </span>
        <span className="text-sm font-medium text-amber-900">
          {tr('thinkingStatus.label')}
        </span>
        <span
          dir="ltr"
          className="ms-auto text-xs font-mono text-amber-700/80"
          title={`${elapsedSeconds}s`}
        >
          {tr('thinkingStatus.elapsed', { seconds: elapsedSeconds })}
        </span>
      </div>
    </div>
  )
}

// Visual labels and Tailwind colour tokens for each palette kind. Kept in one
// place so the badge style stays consistent across the dropdown and any future
// "active skill/agent" indicators.
const PALETTE_KIND_STYLE: Record<
  PaletteKind,
  { label: string; bg: string; text: string }
> = {
  command: { label: 'cmd', bg: 'bg-blue-100', text: 'text-blue-700' },
  skill: { label: 'skill', bg: 'bg-purple-100', text: 'text-purple-700' },
  agent: { label: 'agent', bg: 'bg-emerald-100', text: 'text-emerald-700' },
  plugin: { label: 'plugin', bg: 'bg-amber-100', text: 'text-amber-700' },
  mcp: { label: 'mcp', bg: 'bg-rose-100', text: 'text-rose-700' },
}

interface SlashPaletteProps {
  items: PaletteItem[]
  selectedIndex: number
  onSelect: (item: PaletteItem) => void
  onHover: (index: number) => void
}

// Typeahead dropdown anchored above the textarea. Filtering and keyboard
// navigation live in the parent (Composer) so that the textarea's onKeyDown
// can intercept arrow keys / Enter / Escape without a focus dance between two
// elements. This component is rendering-only.
function SlashPalette({ items, selectedIndex, onSelect, onHover }: SlashPaletteProps) {
  const listRef = useRef<HTMLDivElement | null>(null)

  // Keep the selected row in view when keyboard navigation pushes it past the
  // visible window. We scroll the row, not the parent - the dropdown itself is
  // the scroll container.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const row = list.children[selectedIndex] as HTMLElement | undefined
    if (!row) return
    const rTop = row.offsetTop
    const rBot = rTop + row.offsetHeight
    if (rTop < list.scrollTop) list.scrollTop = rTop
    else if (rBot > list.scrollTop + list.clientHeight)
      list.scrollTop = rBot - list.clientHeight
  }, [selectedIndex])

  if (items.length === 0) return null
  return (
    <div
      // Position above the input, full width of its anchor container. The
      // dropdown body is LTR because every palette token (commands, skill
      // slugs, namespaces) is Latin; Hebrew labels, if any ever appear, still
      // render via `dir="auto"` on the label element itself.
      dir="ltr"
      className="absolute bottom-full left-0 right-0 mb-2 rounded-xl border border-default bg-surface-0 shadow-lg overflow-hidden z-20"
    >
      <div
        ref={listRef}
        className="max-h-64 overflow-y-auto py-1"
        role="listbox"
      >
        {items.map((item, i) => {
          const style = PALETTE_KIND_STYLE[item.kind]
          const isSelected = i === selectedIndex
          return (
            <button
              key={`${item.kind}:${item.value}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              title={item.description ?? undefined}
              onMouseEnter={() => onHover(i)}
              onMouseDown={(e) => {
                // mousedown (not click) so the textarea doesn't lose focus
                // before we finish handling the selection.
                e.preventDefault()
                onSelect(item)
              }}
              className={`w-full flex items-center gap-3 px-3 py-1.5 text-sm text-left ${
                isSelected ? 'bg-blue-50 dark:bg-blue-900/40' : 'hover:bg-surface-1'
              }`}
            >
              <span
                className={`inline-block min-w-[44px] text-center text-[10px] font-medium uppercase tracking-wide rounded px-1.5 py-0.5 shrink-0 ${style.bg} ${style.text}`}
              >
                {style.label}
              </span>
              <span className="font-mono text-fg-1 shrink-0" dir="auto">
                /{item.label}
              </span>
              {item.description && (
                <span className="text-fg-2 text-[12px] truncate">
                  {item.description}
                </span>
              )}
              {item.value !== item.label && (
                <span className="ml-auto text-[11px] text-fg-3 font-mono shrink-0">
                  {item.value}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// `@`-typeahead file picker. Triggered when the user types `@` at the
// start of the composer or after whitespace. Shows workspace files plus
// any addedDirs entries, filtered live by substring against the relative
// path. Mirrors SlashPalette's keyboard model (Up/Down navigate, Enter or
// Tab select, Esc cancel) and rendering shape (anchored above the input,
// LTR body so paths read naturally).
//
// Ranking heuristic: basename matches outrank deep-path matches, recent-
// directory matches outrank old, and an exact path-segment match
// outranks a fragment match. We keep it simple - no character-by-
// character fuzzy match - so the picker is predictable as the user
// types one character at a time.
interface AtPaletteItem {
  absolutePath: string
  // Relative path against the workspace cwd, with forward slashes for
  // display regardless of platform separator. Falls back to the absolute
  // path when the file lies outside the workspace (e.g. addedDirs).
  displayPath: string
  basename: string
}

interface AtPaletteProps {
  items: AtPaletteItem[]
  selectedIndex: number
  onSelect: (item: AtPaletteItem) => void
  onHover: (index: number) => void
  truncated: boolean
  totalIndexed: number
}

function AtPalette({
  items,
  selectedIndex,
  onSelect,
  onHover,
  truncated,
  totalIndexed,
}: AtPaletteProps) {
  const { t: tr } = useTranslation('chat')
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const row = list.children[selectedIndex] as HTMLElement | undefined
    if (!row) return
    const rTop = row.offsetTop
    const rBot = rTop + row.offsetHeight
    if (rTop < list.scrollTop) list.scrollTop = rTop
    else if (rBot > list.scrollTop + list.clientHeight)
      list.scrollTop = rBot - list.clientHeight
  }, [selectedIndex])
  if (items.length === 0) {
    return (
      <div
        dir="ltr"
        className="absolute bottom-full left-0 right-0 mb-2 rounded-xl border border-default dark:border-default bg-surface-0 dark:bg-fg-1 shadow-lg overflow-hidden z-20"
      >
        <div className="px-3 py-2 text-xs text-fg-2" dir="rtl">
          {totalIndexed === 0
            ? tr('atPalette.noWorkspace')
            : tr('atPalette.noMatch')}
        </div>
      </div>
    )
  }
  return (
    <div
      dir="ltr"
      className="absolute bottom-full left-0 right-0 mb-2 rounded-xl border border-default dark:border-default bg-surface-0 dark:bg-fg-1 shadow-lg overflow-hidden z-20"
    >
      <div
        ref={listRef}
        className="max-h-64 overflow-y-auto py-1"
        role="listbox"
      >
        {items.map((item, i) => {
          const isSelected = i === selectedIndex
          const slash = item.displayPath.lastIndexOf('/')
          const parent = slash === -1 ? '' : item.displayPath.slice(0, slash + 1)
          const base = slash === -1 ? item.displayPath : item.displayPath.slice(slash + 1)
          return (
            <button
              key={item.absolutePath}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseEnter={() => onHover(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                onSelect(item)
              }}
              className={`w-full flex items-baseline gap-2 px-3 py-1.5 text-sm text-left ${
                isSelected
                  ? 'bg-blue-50 dark:bg-blue-950/40'
                  : 'hover:bg-surface-1 dark:hover:bg-fg-1/50'
              }`}
            >
              <span aria-hidden className="text-fg-3 dark:text-fg-2 shrink-0">📄</span>
              <span className="font-mono text-fg-3 dark:text-fg-2 text-[12px] shrink-0">
                {parent}
              </span>
              <span className="font-mono text-fg-1 truncate min-w-0">
                {base}
              </span>
            </button>
          )
        })}
      </div>
      {truncated && (
        <div
          dir="rtl"
          className="px-3 py-1.5 border-t border-default dark:border-default text-[11px] text-fg-2 bg-surface-1 dark:bg-fg-1/50"
        >
          {tr('atPalette.truncatedNote', { shown: items.length.toLocaleString(), total: totalIndexed.toLocaleString() })}
        </div>
      )}
    </div>
  )
}

interface ComposerProps {
  onSend: (text: string, attachments: Attachment[]) => void
  onInterruptSend: (text: string, attachments: Attachment[]) => void
  onCancel: () => void
  streaming: boolean
  queuedCount: number
  pendingInsert: string | null
  onInsertHandled: () => void
  // Whole-draft replacement signalled from App level (e.g. a pick from the
  // HistorySearchModal). Mirrors pendingInsert but replaces the entire
  // textarea contents and parks the caret at the end so the user can keep
  // typing or hit Enter immediately. App clears it via onReplaceHandled
  // after the Composer applies it.
  pendingReplace: string | null
  onReplaceHandled: () => void
  // Attachments produced by the App (e.g. from OS-level drag-drop) that the
  // Composer should add to its current attachment chip list.
  pendingAttachments: Attachment[] | null
  onAttachmentsHandled: () => void
  // Categorised palette built from the active session's init inventory. The
  // Composer filters this list by what the user types after `/` and renders
  // the dropdown via SlashPalette.
  paletteItems: PaletteItem[]
  // Native dispatcher for slash commands. Called whenever the user submits a
  // message that begins with `/`. If it returns true, the command was handled
  // locally and the prompt is NOT sent to claude. If false, the message
  // forwards normally (so user-installed skills / plugin commands still work).
  onSlashAction?: (command: string, args: string) => boolean
  // Identifies which session this Composer instance is editing. Used to
  // seed the local draft from the session's persisted composerDraft on
  // mount AND on switch - so reopening a tab restores what the user was
  // typing.
  sessionUid: string
  // Initial draft text to populate the textarea with. Read once per
  // sessionUid change; subsequent edits stay in local state.
  initialDraft: string
  // Called debounced with the latest draft so App can persist it onto
  // the session. Also called immediately with '' on submit.
  onDraftChange: (draft: string) => void
  // Per-workspace submission history surfaced to the Composer for Up/Down
  // recall and Ctrl+R reverse search. The Composer treats this as a
  // read-only snapshot - appends go back through `onHistoryAdd`. Ordered
  // oldest → newest (Up walks backward from the tail).
  history: HistoryEntry[]
  // Append callback fired on every submit (whether routed to claude, shell,
  // or a native slash action). App-side dedupes consecutive duplicates and
  // caps at HISTORY_MAX_PER_WORKSPACE.
  onHistoryAdd: (text: string) => void
  // Ctrl+R hook - opens the App-level HistorySearchModal. Composer signals;
  // App owns the modal state because it also owns the history array.
  onOpenHistorySearch: () => void
  // Workspace file index for the `@`-typeahead picker. App scans on cwd /
  // addedDirs change and passes the snapshot; Composer filters locally as
  // the user types. `truncated` signals that the backend hit its file-
  // count cap so the picker can show a hint instead of pretending it has
  // everything.
  workspaceFiles: { files: string[]; truncated: boolean; total: number }
  // Absolute path of the active workspace, used to render relative paths
  // in the @-palette so the dropdown stays readable for deep file trees.
  workspaceCwd: string | null
  // PR-2: composer behavior preferences (Settings > Composer). The whole
  // ComposerSettings object is passed so future toggles (paste-as-image,
  // drop targets) can be added without changing the prop shape.
  composerSettings: ComposerSettings
  // Phase 6b: when true, attached images go to claude as base64 vision
  // content blocks (Settings → Claude Coverage → image vision). The
  // composer surfaces a small "vision" badge on image-kind chips so the
  // user can tell which files will reach claude as pixels.
  imageVisionEnabled: boolean
  // Persist a settings patch back to glyph-settings.json (App-level).
  // Used by the voice mic's right-click language toggle so the choice
  // survives restarts. Optional in the type — composers that don't
  // need to mutate settings can omit it.
  onComposerSettingsChange?: (patch: Partial<ComposerSettings>) => void
}

function Composer({
  onSend,
  onInterruptSend,
  onCancel,
  streaming,
  queuedCount,
  pendingInsert,
  onInsertHandled,
  pendingReplace,
  onReplaceHandled,
  pendingAttachments,
  onAttachmentsHandled,
  paletteItems,
  onSlashAction,
  sessionUid,
  initialDraft,
  onDraftChange,
  history,
  onHistoryAdd,
  onOpenHistorySearch,
  workspaceFiles,
  workspaceCwd,
  composerSettings,
  onComposerSettingsChange,
  imageVisionEnabled: composerVisionEnabled,
}: ComposerProps) {
  const { t: tr, i18n: composerI18n } = useTranslation(['chat', 'common'])
  // UI direction for the empty-textarea placeholder. When the user
  // starts typing, the textarea's `dir="auto"` picks per-content
  // direction so Hebrew content reads RTL even in English UI.
  const uiDir: 'rtl' | 'ltr' = composerI18n.language === 'he' ? 'rtl' : 'ltr'
  const [draft, setDraft] = useState(initialDraft)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  // History navigation state. `historyIndex == null` means "not in
  // history-nav mode" (the textarea reflects the user's own draft). When
  // null and the user presses Up at the top of the textarea, we save the
  // current draft into `savedDraftRef` and start navigating from the most
  // recent entry. Down past the most recent restores the saved draft and
  // clears the index back to null. Edits during nav DO NOT auto-exit nav
  // mode - matches bash behavior where Up after editing walks further back
  // (losing the edit) rather than aborting the navigation.
  const historyIndexRef = useRef<number | null>(null)
  const savedDraftRef = useRef<string>('')
  // Reset nav state when the user explicitly submits - the index is no
  // longer relevant to whatever they type next. Also reset on session
  // switch (initialDraft change) since history is per-workspace not per-
  // session, but the saved draft was tied to the previous tab's text.
  useEffect(() => {
    historyIndexRef.current = null
    savedDraftRef.current = ''
     
  }, [sessionUid])
  // Re-seed local draft when the user switches tabs: each session has
  // its own persisted draft, so the Composer must reset to whatever the
  // newly-active session was last typing.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: re-seeds the local draft to the newly-active session's saved text on tab switch; sessionUid is the trigger so it only runs when the tab actually changes.
    setDraft(initialDraft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionUid])
  // Debounced persistence: every keystroke updates local state instantly,
  // but we only push the value up to App (which writes through to disk)
  // ~250ms after the last keystroke. Prevents a setSessions-per-keystroke
  // storm on long prompts while still capturing the draft if the user
  // closes the tab moments after typing.
  const draftRef = useRef(draft)
  useEffect(() => {
    draftRef.current = draft
  })
  const persistTimerRef = useRef<number | null>(null)
  useEffect(() => {
    if (persistTimerRef.current != null) {
      window.clearTimeout(persistTimerRef.current)
    }
    persistTimerRef.current = window.setTimeout(() => {
      onDraftChange(draftRef.current)
      persistTimerRef.current = null
    }, 250)
    return () => {
      if (persistTimerRef.current != null) {
        window.clearTimeout(persistTimerRef.current)
      }
    }
  }, [draft, onDraftChange])
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const [paletteIndex, setPaletteIndex] = useState(0)
  // Voice dictation via the Web Speech API. The browser-side
  // SpeechRecognition object isn't in standard DOM TS types, so we cast
  // through `any` at the boundary; everything we touch on it is
  // documented at https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition.
  //
  // Single recognizer, single language at a time. We tried parallel
  // HE + EN recognizers for true auto-detect; the Web Speech API on
  // WebView2 doesn't reliably support two concurrent SpeechRecognition
  // instances (one or both silently fail). The user's language choice
  // is persisted via composerSettings.voiceLanguage, toggleable from
  // the mic's right-click menu.
  const recognizerRef = useRef<{
    start: () => void
    stop: () => void
    abort: () => void
  } | null>(null)
  const [listening, setListening] = useState(false)
  const voiceLang: 'he-IL' | 'en-US' =
    composerSettings.voiceLanguage ?? 'he-IL'
  const setVoiceLang = (next: 'he-IL' | 'en-US') => {
    if (onComposerSettingsChange) {
      onComposerSettingsChange({ voiceLanguage: next })
    }
  }
  // Track whether the browser exposes SpeechRecognition at all - older
  // WebView2 builds may not. Computed once at mount.
  const voiceSupported =
    typeof window !== 'undefined' &&
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)
  // Silence-detection state. Every speech-recognition result resets the
  // silence timer; when it fires without further activity, we auto-send.
  // 2000ms is the industry-standard pause threshold (ChatGPT Voice, Siri):
  // long enough that mid-thought pauses don't trigger a send, short enough
  // that natural end-of-utterance feels responsive.
  const silenceTimerRef = useRef<number | null>(null)
  // Accumulator for committed final transcripts. We never send interim
  // (provisional) text because the recogniser can still revise it; only
  // finals are committed-to-air.
  const finalTranscriptRef = useRef('')
  const [autoSendPending, setAutoSendPending] = useState(false)
  // Voice polish: surface the silence-window countdown as a number so
  // the user knows EXACTLY when auto-send fires. armedAt is the epoch
  // ms when the most recent finalised utterance landed; the render
  // ticks every 200ms and shows `Math.ceil((armedAt + timeout - now)/1000)`.
  // Cleared whenever silenceTimerRef is cleared (any speech activity
  // OR the timer firing).
  const [silenceArmedAt, setSilenceArmedAt] = useState<number | null>(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (!autoSendPending || silenceArmedAt == null) return
    const id = window.setInterval(() => setNowTick(Date.now()), 200)
    return () => window.clearInterval(id)
  }, [autoSendPending, silenceArmedAt])

  // Open the palette when the draft is a single unfinished slash token -
  // starts with `/`, contains no whitespace yet, and the textarea hasn't been
  // pushed into a multi-line composition. Once the user types a space (or
  // newline) we step out of the way so they can write the rest of the message
  // freely; backspacing back to a bare `/foo` re-opens the palette.
  const paletteFilter = (() => {
    if (!draft.startsWith('/')) return null
    if (/\s/.test(draft)) return null
    return draft.slice(1).toLowerCase()
  })()
  const filteredPalette = useMemo(() => {
    if (paletteFilter == null) return []
    if (paletteFilter === '') return paletteItems
    return paletteItems.filter(
      (item) =>
        item.label.toLowerCase().includes(paletteFilter) ||
        item.value.toLowerCase().includes(paletteFilter)
    )
  }, [paletteItems, paletteFilter])
  // Lets Escape hide the dropdown without erasing what the user has typed.
  // Reset on the next filter change so subsequent typing brings it back.
  const [paletteDismissed, setPaletteDismissed] = useState(false)
  const paletteOpen = !paletteDismissed && filteredPalette.length > 0

  // Reset the highlighted row and dismissal whenever the filter changes so
  // the selection never points past the end of a shrunken list and a fresh
  // edit re-opens the palette.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: resets cursor + dismissal flag when filter text changes; setting to identical values is a React bailout.
    setPaletteIndex(0)
    setPaletteDismissed(false)
  }, [paletteFilter])

  // `@`-typeahead state. atTriggerPos is the index of the `@` character
  // that opened the picker (so we know what to replace on selection);
  // atQuery is whatever the user has typed AFTER the `@` so far; atIndex
  // is the highlighted row. atDismissed lets Escape close the dropdown
  // without erasing the `@<query>` the user already typed - they can
  // delete back and re-trigger naturally.
  const [atTriggerPos, setAtTriggerPos] = useState<number | null>(null)
  const [atQuery, setAtQuery] = useState('')
  const [atIndex, setAtIndex] = useState(0)
  const [atDismissed, setAtDismissed] = useState(false)

  // Build the filtered file list. Ranking:
  //   1. exact basename match
  //   2. basename starts-with
  //   3. basename includes
  //   4. relative path includes
  // We keep this client-side because workspaceFiles is already in memory
  // and the user's query changes on every keystroke. A few thousand
  // entries filter in well under a frame on modern hardware.
  const atFilteredItems = useMemo<AtPaletteItem[]>(() => {
    if (atTriggerPos == null) return []
    const cwdPrefix = workspaceCwd ?? ''
    const sep = cwdPrefix.includes('\\') ? '\\' : '/'
    // Build palette items once per workspaceFiles change, with cached
    // displayPath + basename so we don't re-split on every keystroke.
    const allItems: AtPaletteItem[] = workspaceFiles.files.map((absolutePath) => {
      const lastSep = Math.max(
        absolutePath.lastIndexOf('/'),
        absolutePath.lastIndexOf('\\')
      )
      const basename = lastSep === -1 ? absolutePath : absolutePath.slice(lastSep + 1)
      let displayPath = absolutePath
      if (cwdPrefix && absolutePath.startsWith(cwdPrefix + sep)) {
        displayPath = absolutePath.slice(cwdPrefix.length + 1)
      }
      // Normalise display to forward slashes - matches @path convention
      // (claude treats backslashes specially in some shells).
      displayPath = displayPath.replace(/\\/g, '/')
      return { absolutePath, displayPath, basename }
    })
    const q = atQuery.toLowerCase().trim()
    if (!q) return allItems.slice(0, 50)
    type Scored = AtPaletteItem & { score: number }
    const scored: Scored[] = []
    for (const item of allItems) {
      const lower = item.basename.toLowerCase()
      const pathLower = item.displayPath.toLowerCase()
      let score = 0
      if (lower === q) score = 4
      else if (lower.startsWith(q)) score = 3
      else if (lower.includes(q)) score = 2
      else if (pathLower.includes(q)) score = 1
      if (score > 0) scored.push({ ...item, score })
    }
    scored.sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      // Tiebreaker: shorter paths first (typically more relevant).
      return a.displayPath.length - b.displayPath.length
    })
    return scored.slice(0, 50)
  }, [atTriggerPos, atQuery, workspaceFiles.files, workspaceCwd])

  const atOpen = !atDismissed && atTriggerPos != null
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: resets the @-picker cursor when query text changes; setting to identical 0 is a React bailout.
    setAtIndex(0)
  }, [atQuery])

  // Watch the draft + caret for `@` triggers. Opens the picker when the
  // user types `@` at the start or after whitespace; updates atQuery as
  // they continue typing; closes when the typed token ends (whitespace,
  // caret moves elsewhere, or the `@` is deleted). We re-run on every
  // draft change rather than maintaining a parallel cursor model - cheap
  // and avoids drift between state and the textarea.
  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    const value = ta.value
    const caret = ta.selectionStart
    // Walk backward from the caret to find the nearest `@` that has either
    // start-of-text or whitespace immediately before it.
    let triggerPos: number | null = null
    for (let i = caret - 1; i >= 0; i--) {
      const ch = value[i]
      if (ch === '@') {
        if (i === 0 || /\s/.test(value[i - 1])) {
          triggerPos = i
        }
        break
      }
      if (/\s/.test(ch)) break
    }
    if (triggerPos == null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: closes the @-picker when no trigger is found; gated by `atTriggerPos != null` so it bails when already closed.
      if (atTriggerPos != null) setAtTriggerPos(null)
      setAtQuery('')
      return
    }
    const query = value.slice(triggerPos + 1, caret)
    // If the query contains a space, the picker no longer applies - the
    // user has moved past the file token.
    if (/\s/.test(query)) {
      if (atTriggerPos != null) setAtTriggerPos(null)
      setAtQuery('')
      return
    }
    if (atTriggerPos !== triggerPos) {
      setAtTriggerPos(triggerPos)
      setAtDismissed(false)
    }
    setAtQuery(query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  // Insert a chosen file as `@<absolute-path>` at the trigger position,
  // replacing the `@<query>` substring the user typed so far, and append
  // a trailing space. The caret lands right after the inserted token so
  // the user can keep typing context.
  const selectAtItem = (item: AtPaletteItem) => {
    if (atTriggerPos == null) return
    const ta = taRef.current
    if (!ta) return
    const before = draft.substring(0, atTriggerPos)
    const after = draft.substring(atTriggerPos + 1 + atQuery.length)
    const inserted = `@${item.absolutePath}`
    const next = `${before}${inserted}${after.startsWith(' ') ? '' : ' '}${after}`
     
    console.info('[glyph @palette] select', {
      basename: item.basename,
      displayPath: item.displayPath,
    })
    setDraft(next)
    setAtTriggerPos(null)
    setAtQuery('')
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const caret = before.length + inserted.length + 1
      t.setSelectionRange(caret, caret)
    }, 0)
  }

  // Tear down any in-flight recognition session on unmount so the mic icon
  // in the OS-level indicator doesn't stay lit after the user closes the app.
  // Also clears the silence-detection timer so it doesn't fire into a dead
  // component.
  useEffect(() => {
    return () => {
      if (silenceTimerRef.current) {
        window.clearTimeout(silenceTimerRef.current)
        silenceTimerRef.current = null
      }
      try {
        recognizerRef.current?.abort()
      } catch {
        // already torn down
      }
      recognizerRef.current = null
    }
  }, [])

  // Silence threshold before auto-send fires. 2s is the industry-standard
  // pause window used by ChatGPT Voice and Siri - long enough that natural
  // mid-thought pauses don't trigger a send, short enough that end-of-
  // utterance feels responsive.
  const VOICE_SILENCE_TIMEOUT_MS = 2000

  const stopVoice = () => {
    if (silenceTimerRef.current) {
      window.clearTimeout(silenceTimerRef.current)
      silenceTimerRef.current = null
    }
    setAutoSendPending(false)
    setSilenceArmedAt(null)
    finalTranscriptRef.current = ''
    try {
      recognizerRef.current?.stop()
    } catch {
      try {
        recognizerRef.current?.abort()
      } catch {
        // already torn down
      }
    }
    recognizerRef.current = null
    setListening(false)
  }

  // Voice polish: respond to the global keybinding (default Ctrl+Shift+M).
  // The App-level keydown dispatcher fires `glyph:toggle-voice`; we
  // listen here so voice state stays owned by the Composer. Same effect
  // as clicking the mic button, regardless of where focus is.
  //
  // Step 5b: filter on detail.sessionUid so only the *focused* pane's
  // Composer fires. Web Speech API doesn't support concurrent recognizers
  // — without this filter every mounted Composer in a multi-pane tab
  // would race for the mic and break recognition. Events that omit the
  // sessionUid (legacy callers) are accepted as-is so single-pane
  // codepaths keep working.
  const toggleVoiceRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    const onEvt = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { sessionUid?: string }
        | undefined
      if (
        detail?.sessionUid !== undefined &&
        detail.sessionUid !== sessionUid
      ) {
        return
      }
      toggleVoiceRef.current?.()
    }
    window.addEventListener('glyph:toggle-voice', onEvt)
    return () => window.removeEventListener('glyph:toggle-voice', onEvt)
  }, [sessionUid])

  const toggleVoice = () => {
    if (!voiceSupported) return
    if (listening) {
      stopVoice()
      return
    }
    const Ctor =
      (window as unknown as { SpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition
    if (!Ctor) return
    // Single recognizer pinned to the user's chosen language. Auto-detect
    // attempts (parallel recognizers, sequential trial) both failed in
    // practice on Web Speech API / WebView2 — either silently breaking
    // recognition entirely or aborting working sessions because the
    // heuristic "no final in N seconds == wrong language" fires for
    // perfectly working slow recognizers. Right-click the mic to swap
    // languages; the choice is persisted via composerSettings.voiceLanguage.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = new (Ctor as any)()
    r.lang = voiceLang
    r.continuous = true
    r.interimResults = true
    let lastFinalIndex = 0
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onresult = (event: any) => {
      if (silenceTimerRef.current) {
        window.clearTimeout(silenceTimerRef.current)
        silenceTimerRef.current = null
      }
      setSilenceArmedAt(null)
      for (let i = lastFinalIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          finalTranscriptRef.current += event.results[i][0].transcript
          lastFinalIndex = i + 1
        }
      }
      let interim = ''
      for (let i = lastFinalIndex; i < event.results.length; i++) {
        interim += event.results[i][0].transcript
      }
      setDraft(finalTranscriptRef.current + interim)
      silenceTimerRef.current = window.setTimeout(() => {
        silenceTimerRef.current = null
        setAutoSendPending(false)
        setSilenceArmedAt(null)
        if (!finalTranscriptRef.current.trim()) return
        finalTranscriptRef.current = ''
        submitRef.current()
      }, VOICE_SILENCE_TIMEOUT_MS)
      setSilenceArmedAt(Date.now())
      setAutoSendPending(true)
    }
    r.onerror = (e: unknown) => {
      console.warn('[glyph voice] recognizer error', e)
      if (silenceTimerRef.current) {
        window.clearTimeout(silenceTimerRef.current)
        silenceTimerRef.current = null
      }
      setAutoSendPending(false)
      setSilenceArmedAt(null)
      setListening(false)
    }
    r.onend = () => {
      if (silenceTimerRef.current) {
        window.clearTimeout(silenceTimerRef.current)
        silenceTimerRef.current = null
      }
      setAutoSendPending(false)
      setSilenceArmedAt(null)
      setListening(false)
    }
    recognizerRef.current = r
    try {
      r.start()
      setListening(true)
    } catch {
      setListening(false)
    }
  }
  // Keep the ref pointing at the latest toggleVoice closure so the
  // window-event listener (mounted once on first render) always reaches
  // the most recent recognizer-creation handlers + state.
  useEffect(() => {
    toggleVoiceRef.current = toggleVoice
  })

  const selectPaletteItem = (item: PaletteItem) => {
     
    console.info('[glyph palette] selectPaletteItem', { value: item.value, kind: item.kind, hasDispatcher: !!onSlashAction })
    // Try native dispatch first. Glyph-native commands (/theme, /init,
    // /clear, /usage, agents picks, etc.) are actions - when the user
    // selects them from the palette they should fire immediately, NOT
    // insert text the user has to manually send. The dispatcher returns
    // true when it handled the command locally.
    if (onSlashAction) {
      const handled = onSlashAction(item.value, '')
       
      console.info('[glyph palette] dispatch result', { value: item.value, handled })
      if (handled) {
        setDraft('')
        setAttachments([])
        return
      }
    }
    // Not natively handled (skill / plugin / MCP entry / unknown built-in).
    // Insert into the draft with a trailing space so the user can add
    // arguments or context before pressing Enter to send to claude.
    setDraft(`/${item.value} `)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const pos = item.value.length + 2
      t.setSelectionRange(pos, pos)
    }, 0)
  }

  // Revoke blob URLs when attachments are removed/cleared so we don't leak memory.
  useEffect(() => {
    return () => {
      attachments.forEach((a) => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
      })
    }
    // We rely on the cleanup running on unmount; per-attachment cleanup on remove
    // is handled inside removeAttachment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Parse a slash-prefixed prompt and route it through the App's native
  // dispatcher. Returns true when the command was handled locally and the
  // prompt should NOT forward to claude. False means "no native handler for
  // this - send the slash command to claude as text" (so user-installed
  // skills, plugin commands, and anything Glyph doesn't recognise still work
  // by going through claude's own CLI handling).
  const tryNativeDispatch = (text: string): boolean => {
    if (!onSlashAction || !text.startsWith('/')) return false
    const firstSpace = text.indexOf(' ')
    const command = firstSpace === -1 ? text.slice(1) : text.slice(1, firstSpace)
    const args = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim()
    return onSlashAction(command, args)
  }

  const submit = () => {
    const v = draft.trim()
    if (!v && attachments.length === 0) return
    historyIndexRef.current = null
    savedDraftRef.current = ''
    onHistoryAdd(v)
    if (tryNativeDispatch(v)) {
      setDraft('')
      setAttachments([])
      onDraftChange('')
      return
    }
    onSend(v, attachments)
    setDraft('')
    setAttachments([])
    onDraftChange('')
  }

  const submitInterrupt = () => {
    const v = draft.trim()
    if (!v && attachments.length === 0) return
    historyIndexRef.current = null
    savedDraftRef.current = ''
    onHistoryAdd(v)
    if (tryNativeDispatch(v)) {
      setDraft('')
      setAttachments([])
      onDraftChange('')
      return
    }
    onInterruptSend(v, attachments)
    setDraft('')
    setAttachments([])
    onDraftChange('')
  }

  // Always points at the LATEST `submit` so async callers (notably the voice
  // silence timer that fires ~2s after the last speech event) execute the
  // current-render closure rather than the one captured when the recogniser
  // was first wired up - otherwise the auto-send reads a stale empty draft.
  const submitRef = useRef<() => void>(submit)
  /* eslint-disable react-hooks/refs, react-hooks/immutability -- justified: latest-ref pattern for the voice silence timer; reading .current inside the async timer callback is the documented use of useRef. */
  submitRef.current = submit
  /* eslint-enable react-hooks/refs, react-hooks/immutability */

  const addAttachment = (a: Attachment) => {
    setAttachments((prev) => [...prev, a])
    setTimeout(() => taRef.current?.focus(), 0)
  }

  const removeAttachment = (uid: string) => {
    setAttachments((prev) => {
      const removed = prev.find((a) => a.uid === uid)
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
      return prev.filter((a) => a.uid !== uid)
    })
  }

  // Cursor edge predicates for history nav. Bash convention: Up walks
  // history only when the cursor is on the FIRST visible line of the
  // textarea (otherwise it should move the cursor up a line); Down only on
  // the LAST. We test by looking for a newline before / after the caret in
  // the current value - cheap, exact, no layout math.
  const cursorOnFirstLine = (): boolean => {
    const ta = taRef.current
    if (!ta) return true
    return ta.value.substring(0, ta.selectionStart).indexOf('\n') === -1
  }
  const cursorOnLastLine = (): boolean => {
    const ta = taRef.current
    if (!ta) return true
    return ta.value.substring(ta.selectionStart).indexOf('\n') === -1
  }

  // Replace the textarea with a history entry and park the caret at the end
  // so the user can immediately continue typing or hit Enter to submit.
  const replaceDraftWithHistory = (text: string) => {
    setDraft(text)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const end = text.length
      t.setSelectionRange(end, end)
    }, 0)
  }

  // Walk backward in history. First Up snapshots the current draft so a
  // Down past the most-recent entry can restore it. Subsequent Ups
  // decrement the index until we reach the oldest entry (then no-op).
  const navHistoryBack = (): boolean => {
    if (history.length === 0) return false
    if (historyIndexRef.current == null) {
      savedDraftRef.current = draft
      historyIndexRef.current = history.length - 1
    } else if (historyIndexRef.current > 0) {
      historyIndexRef.current -= 1
    } else {
      // Already at oldest - still consume the keystroke so the cursor
      // doesn't escape into multi-line nav on the next press.
      return true
    }
    replaceDraftWithHistory(history[historyIndexRef.current].text)
     
    console.info('[glyph history] nav back', {
      index: historyIndexRef.current,
      total: history.length,
    })
    return true
  }

  // Walk forward. Past the most recent entry restores the saved draft and
  // exits nav mode. When not in nav mode, Down does nothing (returns false
  // so the textarea's default cursor movement applies).
  const navHistoryForward = (): boolean => {
    if (historyIndexRef.current == null) return false
    if (historyIndexRef.current < history.length - 1) {
      historyIndexRef.current += 1
      replaceDraftWithHistory(history[historyIndexRef.current].text)
    } else {
      historyIndexRef.current = null
      const saved = savedDraftRef.current
      savedDraftRef.current = ''
      replaceDraftWithHistory(saved)
    }
     
    console.info('[glyph history] nav forward', {
      index: historyIndexRef.current,
      total: history.length,
    })
    return true
  }

  // Line-editing helpers (Ctrl+U / Ctrl+K / Ctrl+W). Each operates on the
  // current selection range and updates draft + caret position. Returning
  // true means we handled the key; the caller preventDefaults and skips
  // the rest of onKeyDown so the browser's default for the key (when any)
  // doesn't also fire.
  const deleteToLineStart = (): boolean => {
    const ta = taRef.current
    if (!ta) return false
    const pos = ta.selectionStart
    const value = ta.value
    const lineStart = value.lastIndexOf('\n', pos - 1) + 1
    if (lineStart === pos) return true
    const next = value.substring(0, lineStart) + value.substring(pos)
    setDraft(next)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.setSelectionRange(lineStart, lineStart)
    }, 0)
    return true
  }
  const deleteToLineEnd = (): boolean => {
    const ta = taRef.current
    if (!ta) return false
    const pos = ta.selectionStart
    const value = ta.value
    let lineEnd = value.indexOf('\n', pos)
    if (lineEnd === -1) lineEnd = value.length
    if (lineEnd === pos) return true
    const next = value.substring(0, pos) + value.substring(lineEnd)
    setDraft(next)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.setSelectionRange(pos, pos)
    }, 0)
    return true
  }
  // Word-backward delete: skip trailing whitespace, then non-whitespace,
  // exactly like bash's `unix-word-rubout`. Whitespace-only neighbors are
  // a no-op.
  const deleteWordBackward = (): boolean => {
    const ta = taRef.current
    if (!ta) return false
    const pos = ta.selectionStart
    const value = ta.value
    let i = pos
    while (i > 0 && /\s/.test(value[i - 1])) i--
    while (i > 0 && !/\s/.test(value[i - 1])) i--
    if (i === pos) return true
    const next = value.substring(0, i) + value.substring(pos)
    setDraft(next)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.setSelectionRange(i, i)
    }, 0)
    return true
  }

  // Insert text at the textarea's cursor position. Pads with spaces if
  // adjacent to non-whitespace so `@path` tokens land as their own word.
  const insertAtCursor = (text: string) => {
    const ta = taRef.current
    if (!ta) {
      setDraft((d) => (d ? `${d} ${text}` : text))
      return
    }
    const start = ta.selectionStart
    const end = ta.selectionEnd
    setDraft((prev) => {
      const before = prev.substring(0, start)
      const after = prev.substring(end)
      const sep1 = before && !/\s$/.test(before) ? ' ' : ''
      const sep2 = after && !/^\s/.test(after) ? ' ' : ''
      return before + sep1 + text + sep2 + after
    })
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const newPos = start + text.length + 2
      t.setSelectionRange(newPos, newPos)
    }, 0)
  }

  // Apply any pending insertion from the sidebar (`@<path>` tokens).
  useEffect(() => {
    if (pendingInsert == null) return
    insertAtCursor(pendingInsert)
    onInsertHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingInsert])

  // Apply any pending whole-draft replacement (Ctrl+R history pick).
  // Exits history-nav mode because the user has chosen an entry to commit
  // to; subsequent Up/Down should treat the recalled text as the new
  // baseline (a fresh save-draft will snapshot it if the user navigates
  // away again).
  useEffect(() => {
    if (pendingReplace == null) return
    historyIndexRef.current = null
    savedDraftRef.current = ''
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: applies a one-shot whole-draft replacement (Ctrl+R history pick); onReplaceHandled() below clears pendingReplace so the effect bails on the next run.
    setDraft(pendingReplace)
    setTimeout(() => {
      const t = taRef.current
      if (!t) return
      t.focus()
      const end = pendingReplace.length
      t.setSelectionRange(end, end)
    }, 0)
    onReplaceHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingReplace])

  // Apply any pending attachments produced by the App (OS drag-drop).
  useEffect(() => {
    if (pendingAttachments == null || pendingAttachments.length === 0) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: applies a one-shot OS drag-drop attachment payload; onAttachmentsHandled() clears pendingAttachments so the effect bails on the next run.
    setAttachments((prev) => [...prev, ...pendingAttachments])
    setTimeout(() => taRef.current?.focus(), 0)
    onAttachmentsHandled()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingAttachments])

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items
    if (!items) return
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault()
        const blob = item.getAsFile()
        if (!blob) return
        const ext = blob.type.split('/')[1] || 'png'
        try {
          const buf = await blob.arrayBuffer()
          const data = Array.from(new Uint8Array(buf))
          const path = await invoke<string>('save_pasted_image', {
            data,
            extension: ext,
          })
          const previewUrl = URL.createObjectURL(blob)
          addAttachment({
            uid: crypto.randomUUID(),
            path,
            name: basename(path),
            kind: 'image',
            previewUrl,
          })
        } catch (err) {
          console.error('save_pasted_image failed:', err)
        }
        return
      }
    }
  }

  const handleAttach = async () => {
    try {
      const result = await openFileDialog({
        multiple: false,
        directory: false,
        title: tr('chat:dialogs.pickAttachment'),
      })
      if (typeof result === 'string' && result) {
        const originalName = basename(result)
        const isImage = /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(originalName)
        const copiedPath = await invoke<string>('copy_attachment', {
          source: result,
        })
        addAttachment({
          uid: crypto.randomUUID(),
          path: copiedPath,
          name: originalName,
          kind: isImage ? 'image' : 'file',
        })
      }
    } catch (err) {
      console.error('open dialog failed:', err)
    }
  }

  return (
    // px-4 matches the Toolbar's horizontal padding so the inner
    // max-w-5xl rail starts and ends at the same screen x in both
    // bars. py-3 keeps the input bar's slightly taller breathing
    // room (vs the toolbar's quieter py-2).
    <div className="border-t border-default bg-surface-0 px-4 py-3">
      <div className="mx-auto max-w-5xl">
        {attachments.length > 0 && (
          <div dir="ltr" className="flex flex-wrap gap-2 mb-2">
            {attachments.map((a) => (
              <AttachmentChip
                key={a.uid}
                attachment={a}
                onRemove={() => removeAttachment(a.uid)}
                visionEnabled={composerVisionEnabled}
              />
            ))}
          </div>
        )}
        {queuedCount > 0 && (
          <div className="mb-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 inline-flex items-center gap-2">
            <span>⏳</span>
            <span>
              {queuedCount === 1
                ? tr('chat:queue.one')
                : tr('chat:queue.many', { count: queuedCount })}
            </span>
          </div>
        )}
        {/* Auto-send heads-up: when dictation is on and the silence timer is
            counting down, surface the pending send so the user knows their
            current draft is about to fire. Speaking again resets the timer. */}
        {listening && autoSendPending && (() => {
          // Voice polish: numeric countdown. nowTick re-renders every
          // 200ms while armed; ceil-divide gives a stable "2 → 1 → 0"
          // visible second-by-second progression. Cleared by any
          // speech activity OR when the timer fires.
          const remainingMs = silenceArmedAt
            ? Math.max(0, silenceArmedAt + VOICE_SILENCE_TIMEOUT_MS - nowTick)
            : 0
          const remainingSec = Math.ceil(remainingMs / 1000)
          return (
            <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-1.5 inline-flex items-center gap-2">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
              <span>
                {tr('chat:queue.autoSendCountdown', { seconds: remainingSec })}
              </span>
            </div>
          )
        })()}
        {/* Action row direction follows <html dir> via the language
            setting. In Hebrew (RTL) the attach button sits visually
            right, the send button left — RTL chat convention; in
            English (LTR) the order flips naturally. */}
        <div className="flex items-end gap-2">
          <div className="relative flex-1">
            <SlashPalette
              items={filteredPalette}
              selectedIndex={paletteIndex}
              onSelect={selectPaletteItem}
              onHover={setPaletteIndex}
            />
            {atOpen && (
              <AtPalette
                items={atFilteredItems}
                selectedIndex={atIndex}
                onSelect={selectAtItem}
                onHover={setAtIndex}
                truncated={workspaceFiles.truncated}
                totalIndexed={workspaceFiles.total}
              />
            )}
            <textarea
              ref={taRef}
              // When empty, fall back to the UI language's direction so the
              // localized placeholder renders correctly (Hebrew → RTL,
              // English → LTR). Once the user types, dir="auto" picks
              // per-content direction so Hebrew prompts read RTL even in
              // an English UI.
              dir={draft ? 'auto' : uiDir}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // Keyboard contract:
                //   Enter (palette open)   → SELECT the highlighted item.
                //                            Inserts /<command> into the draft
                //                            (or fires the agent dispatcher
                //                            for agent-kind picks). Does NOT
                //                            send. Hit Enter again with the
                //                            palette closed to actually send.
                //   Enter (palette closed) → send (or interrupt-send when
                //                            Ctrl/Cmd is held during stream).
                //   Tab                    → same as Enter-when-palette-open:
                //                            select without sending.
                //   Shift+Enter            → newline (textarea default).
                //   Esc                    → dismiss the palette, keep draft.
                //   ↑/↓ (palette open)     → navigate the palette.
                //   ↑/↓ (palette closed)   → history recall when the caret is
                //                            on the first / last line.
                //   Ctrl+R                 → open the history search modal.
                //   Ctrl+U/K/W             → bash-style line edits.
                //   Ctrl+L                 → /clear (matches terminal muscle
                //                            memory).
                // Modifier shortcuts come BEFORE palette handling so Ctrl+R
                // works even when the palette is open.
                const isMod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
                if (isMod && e.key.toLowerCase() === 'r') {
                  e.preventDefault()
                   
                  console.info('[glyph history] ctrl+r open search', {
                    historyLen: history.length,
                  })
                  if (history.length > 0) onOpenHistorySearch()
                  return
                }
                // Note: Ctrl+L is now routed through the App-level
                // chord dispatcher (PR-4: clearChat is rebindable) so
                // the user's override is honored anywhere - including
                // when the composer is focused. The textarea no longer
                // hardcodes Ctrl+L locally; the window keydown
                // listener receives the event regardless of focus.
                if (isMod && e.key.toLowerCase() === 'u') {
                  e.preventDefault()
                   
                  console.info('[glyph shortcut] ctrl+u delete-to-line-start')
                  deleteToLineStart()
                  return
                }
                if (isMod && e.key.toLowerCase() === 'k') {
                  e.preventDefault()
                   
                  console.info('[glyph shortcut] ctrl+k delete-to-line-end')
                  deleteToLineEnd()
                  return
                }
                if (isMod && e.key.toLowerCase() === 'w') {
                  e.preventDefault()
                   
                  console.info('[glyph shortcut] ctrl+w delete-word-backward')
                  deleteWordBackward()
                  return
                }
                if (atOpen) {
                  // Mirror the slash-palette keyboard contract for the
                  // `@`-picker. Tab and Enter both select; Esc closes
                  // without erasing the typed `@<query>`.
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setAtIndex((i) => Math.min(atFilteredItems.length - 1, i + 1))
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setAtIndex((i) => Math.max(0, i - 1))
                    return
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    const item = atFilteredItems[atIndex]
                    if (item) selectAtItem(item)
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setAtDismissed(true)
                    return
                  }
                }
                if (paletteOpen) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setPaletteIndex((i) => Math.min(filteredPalette.length - 1, i + 1))
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setPaletteIndex((i) => Math.max(0, i - 1))
                    return
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    const item = filteredPalette[paletteIndex]
                    if (item) selectPaletteItem(item)
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setPaletteDismissed(true)
                    return
                  }
                }
                // History recall when neither palette is open AND the caret
                // is at the matching edge of the textarea. Multi-line drafts
                // keep normal cursor movement on interior lines.
                if (
                  !paletteOpen &&
                  !atOpen &&
                  e.key === 'ArrowUp' &&
                  cursorOnFirstLine()
                ) {
                  if (history.length > 0) {
                    e.preventDefault()
                    navHistoryBack()
                    return
                  }
                }
                if (
                  !paletteOpen &&
                  !atOpen &&
                  e.key === 'ArrowDown' &&
                  cursorOnLastLine() &&
                  historyIndexRef.current != null
                ) {
                  e.preventDefault()
                  navHistoryForward()
                  return
                }
                // PR-2: submitOnEnter toggle. true (default) = Enter sends,
                // Shift+Enter newline. false = swap (Shift+Enter sends,
                // Enter newline). Ctrl/Cmd+Enter while streaming always
                // means "interrupt + send" regardless of the toggle - it's
                // a distinct chord, not the same key. Tab is unaffected.
                const submitOnEnter = composerSettings.submitOnEnter
                const isSubmitKey =
                  e.key === 'Enter' &&
                  (submitOnEnter ? !e.shiftKey : e.shiftKey)
                if (isSubmitKey) {
                  e.preventDefault()
                  const interrupt = (e.ctrlKey || e.metaKey) && streaming
                  const text = draft.trim()
                  if (!text && attachments.length === 0) return
                  // Submission resets history-nav state and pushes the
                  // raw entry (as typed, including `!` or `/` prefix) onto
                  // the per-workspace history. App-side dedupes and caps.
                  historyIndexRef.current = null
                  savedDraftRef.current = ''
                  onHistoryAdd(text)
                  // Try the native dispatcher before forwarding to claude.
                  // Commands like /clear, /usage are handled locally; the
                  // skill+agent warning fires here too.
                  if (tryNativeDispatch(text)) {
                    setDraft('')
                    setAttachments([])
                    return
                  }
                  if (interrupt) {
                    onInterruptSend(text, attachments)
                  } else {
                    onSend(text, attachments)
                  }
                  setDraft('')
                  setAttachments([])
                }
              }}
              onPaste={handlePaste}
              onDragOver={(e) => {
                if (internalDragSources.length > 0) {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'copy'
                }
              }}
              onDrop={(e) => {
                if (internalDragSources.length > 0) {
                  e.preventDefault()
                  // Insert all dragged paths as separate @path tokens. Multi-
                  // select drag → multiple references inserted with newlines.
                  const combined = internalDragSources
                    .map((p) => `@${p}`)
                    .join(internalDragSources.length > 1 ? '\n' : '')
                  insertAtCursor(combined)
                  internalDragSources = []
                }
              }}
              placeholder={
                streaming
                  ? tr('chat:composer.placeholderStreaming')
                  : composerSettings.submitOnEnter
                  ? tr('chat:composer.placeholderSubmitOnEnter')
                  : tr('chat:composer.placeholderShiftEnterToSend')
              }
              // PR-2: `glyph-chat-bubble` matches the typography of the
              // bubble the user is about to send; `glyph-composer-min`
              // applies the user's preferred idle height. Old hard-coded
              // `text-[15px] leading-relaxed` removed in favor of vars.
              className="glyph-chat-bubble glyph-composer-min block w-full resize-none rounded-xl border border-strong px-3 py-2 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 max-h-40"
              rows={2}
            />
          </div>
          <button
            onClick={submit}
            disabled={!draft.trim() && attachments.length === 0}
            className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-border-strong disabled:cursor-not-allowed"
            title={streaming ? tr('chat:composer.sendToQueue') : tr('chat:composer.send')}
          >
            {streaming ? tr('chat:composer.queue') : tr('chat:composer.send')}
          </button>
          {streaming && (
            <>
              <button
                onClick={submitInterrupt}
                disabled={!draft.trim() && attachments.length === 0}
                className="rounded-xl bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:bg-border-strong disabled:cursor-not-allowed"
                title={tr('chat:composer.replaceTitle')}
              >
                {tr('chat:composer.replace')}
              </button>
              <button
                onClick={onCancel}
                className="rounded-xl bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 flex items-center gap-1.5"
                aria-label={tr('chat:composer.stop')}
                title={tr('chat:composer.stopTitle')}
              >
                <span
                  className="inline-block w-2.5 h-2.5 bg-surface-0 rounded-sm"
                  aria-hidden="true"
                />
              </button>
            </>
          )}
          {voiceSupported && (
            <button
              onClick={toggleVoice}
              onContextMenu={(e) => {
                // Right-click swaps the active recognition language.
                // Persisted via composerSettings so the choice survives
                // reloads. Single recognizer at a time — see toggleVoice
                // comment for why parallel doesn't work.
                e.preventDefault()
                setVoiceLang(voiceLang === 'he-IL' ? 'en-US' : 'he-IL')
              }}
              title={
                listening
                  ? tr('chat:composer.voiceStop')
                  : tr('chat:composer.voiceStart', {
                      language:
                        voiceLang === 'he-IL'
                          ? tr('chat:composer.voiceLangHebrew')
                          : tr('chat:composer.voiceLangEnglish'),
                    })
              }
              aria-label={
                listening
                  ? tr('chat:composer.voiceStop')
                  : tr('chat:composer.voiceStart', {
                      language:
                        voiceLang === 'he-IL'
                          ? tr('chat:composer.voiceLangHebrew')
                          : tr('chat:composer.voiceLangEnglish'),
                    })
              }
              className={`rounded-xl border px-3 py-2 flex items-center gap-1.5 ${
                listening
                  ? 'border-red-500 bg-red-50 text-red-700 animate-pulse'
                  : 'border-strong text-fg-2 hover:bg-surface-1 hover:text-fg-1'
              }`}
            >
              <span aria-hidden>🎤</span>
              <span className="text-[10px] font-medium uppercase tracking-wide">
                {voiceLang === 'he-IL' ? 'HE' : 'EN'}
              </span>
            </button>
          )}
          <button
            onClick={handleAttach}
            title={tr('chat:composer.attachFile')}
            aria-label={tr('chat:composer.attachFile')}
            className="rounded-xl border border-strong px-3 py-2 text-fg-2 hover:bg-surface-1 hover:text-fg-1"
          >
            📎
          </button>
        </div>
      </div>
    </div>
  )
}

// Strip fields that shouldn't survive an app restart: streaming/queue state,
// transient errors, attachment blob URLs (window-local). Palette inventories
// (slashCommands / skills / agents / plugins / mcpServers) DO survive - they
// describe the user's Claude install, which is stable across restarts, and
// caching them means the `/` palette has content immediately on relaunch
// instead of waiting for the first claude invocation to refresh the init.
function toPersistable(s: Session) {
  return {
    uid: s.uid,
    claudeSessionId: s.claudeSessionId,
    title: s.title,
    totalCost: s.totalCost,
    totalTokens: s.totalTokens,
    model: s.model,
    selectedModel: s.selectedModel,
    permissionMode: s.permissionMode,
    effort: s.effort,
    selectedAgent: s.selectedAgent,
    agentPinned: s.agentPinned,
    slashCommands: s.slashCommands,
    skills: s.skills,
    agents: s.agents,
    plugins: s.plugins,
    mcpServers: s.mcpServers,
    goal: s.goal,
    addedDirs: s.addedDirs,
    archivedAt: s.archivedAt,
    color: s.color,
    manuallyRenamed: s.manuallyRenamed,
    muted: s.muted,
    composerDraft: s.composerDraft,
    messages: s.messages.map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({
        uid: a.uid,
        path: a.path,
        name: a.name,
        kind: a.kind,
      })),
    })),
  }
}

function fromPersisted(raw: unknown): Session {
  const s = raw as Partial<Session>
  return {
    uid: s.uid ?? crypto.randomUUID(),
    // PR4 chunk 2 critical bridge: preserve accountId across the
    // disk -> React-state round-trip. Without this, fromPersisted
    // drops the field every load, React's Session has accountId
    // undefined, the tab indicator can never read a color, and the
    // dot + stripe silently never render — even though the file on
    // disk is correctly stamped. This was the actual root cause of
    // the 2026-05-18 "no colors at all" report.
    accountId: s.accountId ?? undefined,
    // Per-session workspace: preserve across disk round-trip so a
    // tab's cwd choice survives restart. Falls back to undefined when
    // the field is missing (older sessions / fresh tabs) — the App-
    // level fallback to globalDefaultWorkspace handles that case.
    workspaceCwd: s.workspaceCwd ?? undefined,
    claudeSessionId: s.claudeSessionId ?? null,
    title: s.title ?? i18n.t('chat:defaultTitleFallback'),
    messages: (s.messages ?? []).map((m) => ({
      ...m,
      attachments: m.attachments?.map((a) => ({ ...a, previewUrl: undefined })),
    })),
    totalCost: s.totalCost ?? 0,
    totalTokens: s.totalTokens ?? { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
    model: s.model ?? '-',
    selectedModel: s.selectedModel ?? null,
    permissionMode: s.permissionMode ?? 'acceptEdits',
    effort: s.effort ?? null,
    selectedAgent: s.selectedAgent ?? null,
    agentPinned: s.agentPinned ?? false,
    isStreaming: false,
    error: null,
    queue: [],
    slashCommands: s.slashCommands ?? [],
    skills: s.skills ?? [],
    agents: s.agents ?? [],
    plugins: s.plugins ?? [],
    mcpServers: s.mcpServers ?? [],
    streamStartedAt: null,
    liveTokens: null,
    goal: s.goal ?? null,
    addedDirs: s.addedDirs ?? undefined,
    archivedAt: s.archivedAt ?? undefined,
    color: s.color ?? null,
    manuallyRenamed: s.manuallyRenamed ?? false,
    muted: s.muted ?? false,
    composerDraft: s.composerDraft ?? '',
  }
}

// ─── Cross-window archive broadcasters ─────────────────────────────────
// Module-scope so the App component's earlier mutation sites can call
// them without TDZ issues. Pure functions over Tauri's emit - no React
// state, no closures over component scope.
function broadcastArchiveAdd(entries: Session[]) {
  for (const entry of entries) {
    emit('glyph:archive-add', toPersistable(entry)).catch((err) =>
      console.error('[glyph archive sync] emit add failed', err)
    )
  }
}
function broadcastArchiveRemove(uids: string[]) {
  for (const uid of uids) {
    emit('glyph:archive-remove', { uid }).catch((err) =>
      console.error('[glyph archive sync] emit remove failed', err)
    )
  }
}

// Build stamp printed once at app boot. If the user runs `/theme` and these
// diagnostic console lines don't show up, the running bundle is stale and the
// dispatch chain we shipped hasn't loaded - clear WebView2 cache and restart.
 
console.info('[glyph build] App module evaluated at', new Date().toISOString(), '- diagnostics: glyph theme / glyph palette')

// PaneSurface — the chat surface for a single pane (workspace band + find
// bar + transcript + toolbar + streaming chip + composer). Step 1 of
// _plans/2026-05-18-split-panes-per-tab.md: extracted from App's inline
// render so step 2 can place it inside a LayoutNode tree. Today it's
// invoked once with the active session; step 3 invokes it once per leaf
// pane.
//
// `host` is the App→pane coupling as one explicit bag. Step 2-4 split
// host fields into pane-local vs app-global. The goal of step 1 is
// structural only: zero behavior change vs the inline JSX it replaced.
// Where a host field's narrowest type lives in a private interface inside
// App, the host typing falls back to `any` with a `step-1` TODO — tightened
// once we extract the supporting types in step 2.
interface PaneSurfaceHost {
  // step-1 TODO: keep `any` until we lift i18next's TFunction type into
  // a shared module. Tightened in step 4 when we promote the file.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tr: any

  // Workspace for this pane (per-session today, pane-local in step 4)
  cwd: string | null
  handleChooseWorkspace: () => void

  // Transcript scroll (window-scoped today, pane-scoped in step 4)
  scrollRef: React.RefObject<HTMLDivElement | null>
  isScrolledUp: boolean
  setIsScrolledUp: React.Dispatch<React.SetStateAction<boolean>>

  // In-session find (window-scoped today, pane-scoped in step 4)
  findOpen: boolean
  findQuery: string
  setFindQuery: React.Dispatch<React.SetStateAction<string>>
  findOpts: FindOpts
  setFindOpts: React.Dispatch<React.SetStateAction<FindOpts>>
  findMatches: FindMatch[]
  findActiveIndex: number
  findStatus: FindStatus
  findError: string | null
  findDurationMs: number
  findPeekOpen: boolean
  setFindPeekOpen: React.Dispatch<React.SetStateAction<boolean>>
  findHighlightsByMessage: Map<string, FindMatch[]>
  findActiveMatch: FindMatch | null
  findPattern: ReturnType<typeof compilePattern>
  handleFindAdvance: (dir: 'next' | 'prev') => void
  handleFindJumpTo: (globalIndex: number) => void
  handleFindClose: () => void

  // Message-level actions
  handleQueueFireNow: (paneUid: string, messageId: string) => void
  handleQueueCancel: (paneUid: string, messageId: string) => void
  handleShellTogglePrompt: (paneUid: string, messageId: string) => void

  // Toolbar callbacks
  // step-1 TODO: signatures use union literals inside App. Tighten when
  // those are lifted to module scope.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleModelChange: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handlePermissionChange: (mode: any) => void
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleEffortChange: (effort: any) => void
  handleClearAgent: () => void
  handleTogglePinAgent: () => void

  // Account / window context (read by Toolbar inline callbacks)
  // step-1 TODO: AccountsFile + SettingsCategory live inside App. Tighten
  // when those are lifted to module scope.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  accountsFile: any
  currentWindowAccountId: string | null
  currentWindowLabel: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setAccountsFile: React.Dispatch<React.SetStateAction<any>>

  // Tab / session mutators (used by Toolbar's branch & duplicate paths)
  setSessions: React.Dispatch<React.SetStateAction<Session[]>>
  sessionCounter: React.MutableRefObject<number>
  setActiveUid: React.Dispatch<React.SetStateAction<string>>

  // Settings entry points
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setSettingsInitialCategory: React.Dispatch<React.SetStateAction<any>>
  setShowSettings: React.Dispatch<React.SetStateAction<boolean>>

  // Shared HTML context-menu host
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  openContextMenu: any

  // Composer callbacks
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleSend: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleInterruptSend: any
  handleCancel: () => void

  // Composer one-shot signals (read+ack pattern)
  pendingInsert: string | null
  setPendingInsert: React.Dispatch<React.SetStateAction<string | null>>
  pendingReplace: string | null
  setPendingReplace: React.Dispatch<React.SetStateAction<string | null>>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pendingAttachments: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setPendingAttachments: React.Dispatch<React.SetStateAction<any>>

  // Composer auxiliary data
  paletteItems: PaletteItem[]
  // step-1 TODO: handleSlashAction returns boolean in App. Tighten in step 4.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleSlashAction: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  historyByWorkspace: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handleHistoryAdd: any
  setHistorySearchOpen: React.Dispatch<React.SetStateAction<boolean>>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  workspaceFiles: any
  glyphSettings: GlyphSettings
  updateGlyphSettings: (patch: Partial<GlyphSettings>) => void
}

interface PaneSurfaceProps {
  pane: Session | null
  host: PaneSurfaceHost
  // Step 3b: right-click on the workspace band routes here. App opens
  // the pane-actions menu (Split right / Split down / Close pane). Left
  // optional so callers in earlier steps / future contexts (e.g. zoom
  // overlay) can skip wiring it.
  onPaneContextMenu?: (e: React.MouseEvent) => void
  // Step 4c: when set, PaneSurface renders a thin header strip above
  // the find bar with the pane title and a × button calling this. Acts
  // as the "this pane is in a split" signal — ResizableLayout sets it
  // for container leaves AND the zoom overlay, and leaves it undefined
  // for single-pane tabs (no header strip, looks identical to today).
  onClosePane?: () => void
}

/* eslint-disable react-hooks/refs, react-hooks/immutability -- justified: the PaneSurfaceHost object bundles refs (scrollRef, sessionCounter) alongside plain values (tr, cwd, callbacks); the React Compiler can't disambiguate property accesses on the bag, so every `host.X` read trips refs and mutations (e.g. host.sessionCounter.current += 1) trip immutability. Reads of actual refs are confined to event handlers below — the architecture is the existing step-4 pane host pattern and is reviewed. */
function PaneSurface({ pane, host, onPaneContextMenu, onClosePane }: PaneSurfaceProps) {
  return (
    <>
      {onClosePane && pane && (
        <div className="px-3 py-1 flex items-center gap-2 text-[11px] border-b border-default dark:border-default bg-surface-2/60 dark:bg-fg-1/40 shrink-0">
          <span
            dir="auto"
            className="font-medium truncate text-fg-1 dark:text-fg-3 flex-1 min-w-0"
            title={pane.title}
          >
            {pane.title}
          </span>
          <button
            type="button"
            onClick={onClosePane}
            title={host.tr('chrome:menus.closePane') + '  (Alt+W)'}
            aria-label={host.tr('chrome:menus.closePane')}
            className="text-fg-2 dark:text-fg-3 hover:text-red-600 dark:hover:text-red-400 p-0.5 rounded hover:bg-surface-3 dark:hover:bg-fg-1 shrink-0"
          >
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3 3 L13 13 M13 3 L3 13" />
            </svg>
          </button>
        </div>
      )}
      <main className="flex-1 flex flex-col min-h-0 relative">
        {/* In-session find bar (Ctrl+F). Sits above the transcript so
            it visually anchors to the chat area, not the toolbar.
            Conditionally mounted so the scrollHeight and the bubbles'
            memoization are unaffected when find is closed. */}
        {host.findOpen && (
          <FindBar
            query={host.findQuery}
            onQueryChange={host.setFindQuery}
            opts={host.findOpts}
            onOptsChange={host.setFindOpts}
            matches={host.findMatches}
            activeIndex={host.findActiveIndex}
            status={host.findStatus}
            error={host.findError}
            durationMs={host.findDurationMs}
            peekOpen={host.findPeekOpen}
            onPeekToggle={() => {
              host.setFindPeekOpen((p) => !p)
              console.info('[glyph find] peek', { open: !host.findPeekOpen })
            }}
            onAdvance={host.handleFindAdvance}
            onJumpTo={host.handleFindJumpTo}
            onClose={host.handleFindClose}
          />
        )}
        {/* Per-session workspace band. Sits between the tab strip and
            the message list as the calm, always-visible context anchor
            for "where does this session run?". Distinct from the top
            status-bar pill (which is window-wide chrome) — this one is
            strictly per-tab and updates as you switch tabs. Click opens
            the same folder picker as the status pill but stamps the
            active session's workspaceCwd only. Visual: no slab, just a
            soft hover pill aligned with the chat list's px-6 gutter so
            it reads as part of the content, not chrome. */}
        {pane && (
          <div className="px-6 pt-2.5 pb-1 flex">
            <button
              type="button"
              onClick={() => {
                console.info('[glyph workspace-band] click', {
                  uid: pane.uid,
                  cwd: host.cwd,
                })
                host.handleChooseWorkspace()
              }}
              onContextMenu={(e) => {
                // Step 3b: right-click on the workspace band is the
                // discoverable pane-actions surface (Split right / Split
                // down / Close pane). Step 4 adds a proper per-pane header
                // strip with explicit buttons. Skip when no handler is
                // wired so the browser default context menu still works.
                if (onPaneContextMenu) {
                  e.preventDefault()
                  onPaneContextMenu(e)
                }
              }}
              title={
                host.cwd
                  ? host.tr('chat:workspaceBand.tooltip', { path: host.cwd })
                  : host.tr('chat:workspaceBand.emptyTooltip')
              }
              className="group inline-flex items-center gap-1.5 rounded-md px-2 py-1 -ms-2 text-[11px] text-fg-2 dark:text-fg-3 hover:text-fg-1 dark:hover:text-surface-0 hover:bg-surface-2 dark:hover:bg-fg-1/60 transition-colors max-w-full"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-3.5 h-3.5 opacity-70 group-hover:opacity-100 transition-opacity shrink-0"
                aria-hidden="true"
              >
                <path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5z" />
              </svg>
              <span
                dir="auto"
                className="font-medium tracking-tight truncate max-w-[280px]"
              >
                {host.cwd ? basename(host.cwd) : host.tr('chat:workspaceBand.empty')}
              </span>
            </button>
          </div>
        )}
        <div
          ref={host.scrollRef}
          onScroll={(e) => {
            // Threshold (in CSS px) below which we consider "at bottom"
            // and don't show the jump-to-bottom hint. 80 catches typical
            // overshoots from the smooth-scroll on new messages.
            const el = e.currentTarget
            const atBottom =
              el.scrollHeight - el.scrollTop - el.clientHeight < 80
            if (atBottom && host.isScrolledUp) host.setIsScrolledUp(false)
            else if (!atBottom && !host.isScrolledUp) host.setIsScrolledUp(true)
          }}
          className="flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        >
          {/* PR-2: `glyph-chat-list` reads the message gap from the
              user's density setting via --glyph-density-gap. `flex
              flex-col` is required so CSS `gap` applies; replaces
              the old `space-y-4` (margin-on-children pattern). */}
          <div className="mx-auto max-w-5xl px-6 py-6 w-full flex flex-col glyph-chat-list">
            {pane && pane.messages.length === 0 && (
              // dir dropped — direction follows <html dir> via i18n.
              <div className="text-center text-fg-2 py-16">
                <p className="text-lg">{host.tr('chat:empty.title')}</p>
                <p className="text-sm mt-2">{host.tr('chat:empty.body')}</p>
              </div>
            )}
            {pane?.messages.map((m) => (
              <ChatBubble
                key={m.id}
                message={m}
                sessionUid={pane.uid}
                onPendingAction={
                  m.pending
                    ? (action) => {
                        if (action === 'fire') host.handleQueueFireNow(pane.uid, m.id)
                        else host.handleQueueCancel(pane.uid, m.id)
                      }
                    : undefined
                }
                onShellTogglePrompt={
                  m.role === 'shell'
                    ? (messageId) => host.handleShellTogglePrompt(pane.uid, messageId)
                    : undefined
                }
                findHighlights={
                  host.findOpen ? host.findHighlightsByMessage.get(m.id) : undefined
                }
                findActiveMatch={
                  host.findOpen && host.findActiveMatch?.messageId === m.id
                    ? host.findActiveMatch
                    : null
                }
                findRegex={host.findOpen ? host.findPattern.regex : null}
                findOpts={host.findOpen ? host.findOpts : undefined}
              />
            ))}
            {/* In-chat "Claude is thinking…" indicator. Shown only when the
                session is streaming AND there's nothing visibly in progress
                at the tail of the transcript — i.e. user just sent, or just
                submitted an AskUserQuestion, or claude finished a tool and
                is composing the next chunk. Hidden when a running tool or
                an assistant text bubble already signals work in progress. */}
            {/* Phase 6a: partial-message ghost bubble. Visible only when
                there's accumulated streaming text and the canonical
                sdk:assistant hasn't replaced it yet. Sits above the
                thinking bubble so the user sees text-as-it-types rather
                than the dots-then-jump experience. */}
            {pane?.streamingAssistantText && (
              <div
                className="mx-auto max-w-4xl w-full my-1 rounded-2xl border border-amber-200 bg-amber-50/30 px-5 py-3"
                data-testid="streaming-assistant-bubble"
                dir="auto"
              >
                <div className="whitespace-pre-wrap text-sm text-fg-1">
                  {pane.streamingAssistantText}
                  <span
                    aria-hidden
                    className="inline-block w-1.5 h-3 ms-1 bg-amber-500 animate-pulse align-text-bottom"
                  />
                </div>
              </div>
            )}
            {pane?.isStreaming &&
              pane.streamStartedAt != null &&
              !pane.streamingAssistantText &&
              (() => {
                if (pane.messages.length === 0) return false
                const last = pane.messages[pane.messages.length - 1]
                if (last.role === 'assistant') return false
                if (last.role === 'tool' && last.tool?.status === 'running')
                  return false
                return true
              })() && <ChatThinkingBubble startedAt={pane.streamStartedAt} />}
            {pane?.error && (
              <div
                dir="ltr"
                className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 font-mono"
              >
                <div className="font-semibold mb-1">SDK error</div>
                <div className="whitespace-pre-wrap">{pane.error}</div>
              </div>
            )}
          </div>
        </div>
        {host.isScrolledUp && (
          <button
            type="button"
            onClick={() => {
               
              console.info('[glyph chat] jump-to-bottom clicked')
              host.scrollRef.current?.scrollTo({
                top: host.scrollRef.current.scrollHeight,
                behavior: 'smooth',
              })
            }}
            title={host.tr('chat:transcript.jumpToBottomTitle')}
            aria-label={host.tr('chat:transcript.jumpToBottomAria')}
            className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-fg-1/90 hover:bg-fg-1 text-white rounded-full shadow-lg px-3 py-1.5 text-xs flex items-center gap-2 transition-opacity backdrop-blur-sm border border-white/10"
          >
            <span>{host.tr('chat:transcript.newMessagesPill')}</span>
          </button>
        )}
      </main>
      {pane && (
        <Toolbar
          session={pane}
          onModelChange={host.handleModelChange}
          onPermissionChange={host.handlePermissionChange}
          onEffortChange={host.handleEffortChange}
          onClearAgent={host.handleClearAgent}
          onTogglePinAgent={host.handleTogglePinAgent}
          accounts={host.accountsFile?.accounts ?? []}
          windowAccountId={host.currentWindowAccountId}
          onSetWindowAccount={async (accountId) => {
            console.info('[glyph account] set-window-account dispatch', {
              window: host.currentWindowLabel,
              accountId,
            })
            try {
              await invoke('glyph_set_window_account', {
                windowLabel: host.currentWindowLabel,
                accountId,
              })
              // Refresh local state + every other window's listener
              // by emitting glyph:accounts-changed (the App-level
              // load() picks it up). Optimistic update keeps the
              // chip from flashing the old value mid-roundtrip.
              host.setAccountsFile((prev: typeof host.accountsFile) =>
                prev
                  ? {
                      ...prev,
                      perWindowAccount: {
                        ...prev.perWindowAccount,
                        [host.currentWindowLabel]: accountId,
                      },
                    }
                  : prev,
              )
              void emit('glyph:accounts-changed', {})
            } catch (e) {
              console.error('[glyph account] set-window-account failed', e)
            }
          }}
          onSwitchSessionAccount={(accountId) => {
            if (!pane || pane.accountId === accountId) return
            console.info('[glyph account] switch session account', {
              uid: pane.uid,
              from: pane.accountId,
              to: accountId,
              hadClaudeSession: !!pane.claudeSessionId,
            })
            // Drop claudeSessionId on switch — claude --resume is
            // tied to the credential that created the session, so
            // the next turn cannot resume under the new account.
            // React-side history stays visible; claude server-side
            // starts fresh.
            const targetUid = pane.uid
            host.setSessions((prev) =>
              prev.map((s) =>
                s.uid === targetUid
                  ? { ...s, accountId, claudeSessionId: null }
                  : s,
              ),
            )
          }}
          onOpenNewTabWithAccount={(accountId) => {
            if (!pane) return
            console.info('[glyph account] new-tab-with-account', {
              fromUid: pane.uid,
              accountId,
              hasDraft: (pane.composerDraft ?? '').length > 0,
            })
            host.sessionCounter.current += 1
            const fresh: Session = {
              ...newSession(host.sessionCounter.current),
              accountId,
              // Preserve composer draft + per-session prefs so the
              // branch feels like a continuation, not a surprise.
              composerDraft: pane.composerDraft ?? '',
              selectedModel: pane.selectedModel,
              permissionMode: pane.permissionMode,
              effort: pane.effort,
            }
            host.setSessions((prev) => [...prev, fresh])
            host.setActiveUid(fresh.uid)
          }}
          onOpenAccountsSettings={() => {
            host.setSettingsInitialCategory('accounts')
            host.setShowSettings(true)
          }}
          onOpenContextMenu={host.openContextMenu}
        />
      )}
      <StreamingStatus
        startedAt={pane?.streamStartedAt ?? null}
        slashCommands={pane?.slashCommands ?? []}
        liveTokens={pane?.liveTokens ?? null}
        agent={pane?.selectedAgent ?? null}
      />
      <ShellQueueChip
        pending={
          pane
            ? pane.messages
                .filter(
                  (m) =>
                    m.role === 'shell' &&
                    m.shell &&
                    m.shell.includeInPrompt &&
                    m.shell.consumedAt == null
                )
                .map((m) => ({
                  id: m.id,
                  command: m.shell!.command,
                  bytes:
                    m.shell!.stdout.length + m.shell!.stderr.length,
                }))
            : []
        }
        onDropEntry={(messageId) => {
          if (!pane) return
          host.handleShellTogglePrompt(pane.uid, messageId)
        }}
        onClearAll={() => {
          if (!pane) return
          const sessionUid = pane.uid
          host.setSessions((prev) =>
            prev.map((s) => {
              if (s.uid !== sessionUid) return s
              const messages = s.messages.map((m) =>
                m.role === 'shell' &&
                m.shell &&
                m.shell.includeInPrompt &&
                m.shell.consumedAt == null
                  ? { ...m, shell: { ...m.shell, includeInPrompt: false } }
                  : m
              )
              return { ...s, messages }
            })
          )
        }}
      />
      <Composer
        onSend={host.handleSend}
        onInterruptSend={host.handleInterruptSend}
        onCancel={host.handleCancel}
        streaming={pane?.isStreaming ?? false}
        queuedCount={pane?.queue.length ?? 0}
        pendingInsert={host.pendingInsert}
        onInsertHandled={() => host.setPendingInsert(null)}
        pendingReplace={host.pendingReplace}
        onReplaceHandled={() => host.setPendingReplace(null)}
        pendingAttachments={host.pendingAttachments}
        onAttachmentsHandled={() => host.setPendingAttachments(null)}
        paletteItems={host.paletteItems}
        onSlashAction={host.handleSlashAction}
        sessionUid={pane?.uid ?? ''}
        initialDraft={pane?.composerDraft ?? ''}
        onDraftChange={(text) => {
          if (!pane) return
          const targetUid = pane.uid
          host.setSessions((prev) =>
            prev.map((s) =>
              s.uid === targetUid && s.composerDraft !== text
                ? { ...s, composerDraft: text }
                : s,
            ),
          )
        }}
        history={host.cwd ? host.historyByWorkspace[host.cwd] ?? [] : []}
        onHistoryAdd={host.handleHistoryAdd}
        onOpenHistorySearch={() => {
           
          console.info('[glyph history] open search modal')
          host.setHistorySearchOpen(true)
        }}
        workspaceFiles={host.workspaceFiles}
        workspaceCwd={host.cwd}
        imageVisionEnabled={
          host.glyphSettings.harness?.imageVision?.enabled !== false
        }
        composerSettings={host.glyphSettings.composer ?? DEFAULT_COMPOSER}
        onComposerSettingsChange={(patch) => {
          // Persist composer changes from inside the Composer back
          // to glyph-settings.json. Used by the voice mic's
          // right-click language toggle (Polish: language survives
          // restart). Merges with the existing composer block so
          // unrelated fields aren't reset.
          host.updateGlyphSettings({
            composer: {
              ...(host.glyphSettings.composer ?? DEFAULT_COMPOSER),
              ...patch,
            },
          })
        }}
      />
    </>
  )
}
/* eslint-enable react-hooks/refs, react-hooks/immutability */

// PaneErrorBoundary — wraps each PaneSurface inside ResizableLayout so a
// render crash in one pane (a malformed tool message, a bad attachment
// blob, etc.) doesn't unmount the whole tab and take its siblings with
// it. Per the council's "Security" section in
// _plans/2026-05-18-split-panes-per-tab.md: crash isolation is the only
// reason this exists. Recovery UI is intentionally minimal — title +
// error excerpt + "Try again" (re-mount) + "Close pane" (delegate to
// the same callback the header strip's × uses).
//
// Class component because the React functional API still has no
// useErrorBoundary; using a class is the standard pattern.
interface PaneErrorBoundaryProps {
  paneId: PaneId
  onClose: () => void
  children: ReactNode
}
interface PaneErrorBoundaryState {
  error: Error | null
}
class PaneErrorBoundary extends Component<
  PaneErrorBoundaryProps,
  PaneErrorBoundaryState
> {
  state: PaneErrorBoundaryState = { error: null }
  static getDerivedStateFromError(error: Error): PaneErrorBoundaryState {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
     
    console.error('[panes error] render crash', {
      paneId: this.props.paneId,
      message: error.message,
      stack: error.stack,
      componentStack: info.componentStack,
    })
  }
  render() {
    if (this.state.error) {
      const title = i18n.t('chrome:menus.paneCrashTitle')
      const tryAgain = i18n.t('chrome:menus.paneCrashTryAgain')
      const closePane = i18n.t('chrome:menus.closePane')
      return (
        <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3 text-center">
          <div className="text-sm font-medium text-red-600 dark:text-red-400">
            {title}
          </div>
          <pre
            dir="ltr"
            className="text-xs text-fg-2 dark:text-fg-3 max-w-md whitespace-pre-wrap break-words font-mono opacity-70"
          >
            {this.state.error.message}
          </pre>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="text-xs px-3 py-1 rounded border border-strong dark:border-default hover:bg-surface-2 dark:hover:bg-fg-1"
            >
              {tryAgain}
            </button>
            <button
              type="button"
              onClick={this.props.onClose}
              className="text-xs px-3 py-1 rounded border border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950"
            >
              {closePane}
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

// ResizableLayout — walks a tab's LayoutNode tree and renders a PaneSurface
// per leaf. Container nodes render through `react-resizable-panels` v4
// (Group / Panel / Separator). Leaves get an onMouseDown that promotes
// them to the active pane on click. The active-pane visual border is
// applied here (not in PaneSurface) so it only ever appears when there
// are multiple panes to disambiguate between.
interface ResizableLayoutProps {
  tab: Tab | null
  sessions: Session[]
  host: PaneSurfaceHost
  activePaneId: PaneId
  onFocusPane: (paneId: PaneId) => void
  onPaneContextMenu: (e: React.MouseEvent, paneId: PaneId) => void
  // Step 4a: react-resizable-panels reports the container's new ratio
  // map (0..100 percentages, keyed by panel id) after the user releases
  // the divider. We translate it back into ordered ratios (0..1 floats)
  // and stash it into tabLayouts so a refresh restores the user's drag.
  onUpdateRatios: (
    tabId: TabId,
    containerId: ContainerId,
    ratios: number[],
  ) => void
  // Step 4c: close a specific pane (called by the per-pane header strip's
  // × button). App's closeActivePane(paneId) accepts the optional arg.
  onClosePane: (paneId: PaneId) => void
}

function ResizableLayout({
  tab,
  sessions,
  host,
  activePaneId,
  onFocusPane,
  onPaneContextMenu,
  onUpdateRatios,
  onClosePane,
}: ResizableLayoutProps) {
  if (!tab) {
    return <PaneSurface pane={null} host={host} />
  }
  // Step 4b: zoom mode renders ONLY the zoomed pane at full size, ignoring
  // the rest of the layout tree. The amber inset ring signals "zoomed"
  // (distinct from the blue active-pane ring) so the user knows why
  // they're not seeing their siblings. Falls through to the normal tree
  // walk if zoomedPaneId points at a stale pane (defensive).
  if (tab.zoomedPaneId !== null) {
    const zoomedId = tab.zoomedPaneId
    const pane = sessions.find((s) => s.uid === zoomedId) ?? null
    if (pane) {
      return (
        <div
          className="flex-1 flex flex-col min-h-0 ring-1 ring-inset ring-amber-400/60 dark:ring-amber-300/50"
          onMouseDown={() => onFocusPane(zoomedId)}
        >
          <PaneErrorBoundary
            paneId={zoomedId}
            onClose={() => onClosePane(zoomedId)}
          >
            <PaneSurface
              pane={pane}
              host={host}
              onPaneContextMenu={(e) => onPaneContextMenu(e, zoomedId)}
              onClosePane={() => onClosePane(zoomedId)}
            />
          </PaneErrorBoundary>
        </div>
      )
    }
  }
  const isSplit = tab.layout.kind === 'container'

  function renderLeaf(
    leaf: { kind: 'leaf'; paneId: PaneId },
    insideContainer: boolean,
  ): ReactNode {
    const pane = sessions.find((s) => s.uid === leaf.paneId) ?? null
    const isActiveLeaf = leaf.paneId === activePaneId
    // Step 3b active border: only render when there's more than one pane
    // in the tab — a single-pane tab doesn't need a "you are here" hint.
    const borderClass = isSplit
      ? isActiveLeaf
        ? 'ring-1 ring-inset ring-blue-400/60 dark:ring-blue-300/50'
        : 'ring-1 ring-inset ring-transparent'
      : ''
    // The leaf wrapper only owns focus-on-click. Right-click routing
    // is wired inside PaneSurface (workspace band onContextMenu →
    // host.onPaneContextMenu) so browser-native context menus still
    // work inside textareas and message bubbles.
    const inner = (
      <div
        className={`flex-1 flex flex-col min-h-0 ${borderClass}`}
        onMouseDown={() => onFocusPane(leaf.paneId)}
      >
        <PaneErrorBoundary
          paneId={leaf.paneId}
          onClose={() => onClosePane(leaf.paneId)}
        >
          <PaneSurface
            pane={pane}
            host={host}
            onPaneContextMenu={(e) => onPaneContextMenu(e, leaf.paneId)}
            onClosePane={isSplit ? () => onClosePane(leaf.paneId) : undefined}
          />
        </PaneErrorBoundary>
      </div>
    )
    if (insideContainer) {
      // Inside Group: each leaf gets its own Panel sized by ratio. The
      // Panel internally renders a wrapper div with overflow:auto — we
      // override to overflow:hidden because PaneSurface manages its own
      // transcript scroll. className adds the flex column directives so
      // PaneSurface's children stack vertically.
      return (
        <RrpPanel
          key={leaf.paneId}
          id={leaf.paneId}
          defaultSize={undefined}
          minSize="15%"
          className="flex flex-col"
          style={{ overflow: 'hidden' }}
        >
          {inner}
        </RrpPanel>
      )
    }
    return inner
  }

  function renderNode(node: LayoutNode, insideContainer: boolean): ReactNode {
    if (node.kind === 'leaf') {
      return renderLeaf(node, insideContainer)
    }
    const orientation = node.dir === 'row' ? 'horizontal' : 'vertical'
    // Build the panel id → percentage map for defaultLayout. Library
    // expects 0..100 numbers; our ratios are 0..1 floats.
    const defaultLayout: Record<string, number> = {}
    for (let i = 0; i < node.children.length; i++) {
      const c = node.children[i]
      const id = c.kind === 'leaf' ? c.paneId : c.id
      defaultLayout[id] = (node.ratios[i] ?? 1 / node.children.length) * 100
    }
    const children: ReactNode[] = []
    node.children.forEach((c, i) => {
      if (i > 0) {
        children.push(<RrpSeparator key={`sep-${node.id}-${i}`} />)
      }
      if (c.kind === 'leaf') {
        children.push(renderLeaf(c, true))
      } else {
        // Nested container (step 4): wrap the recursive Group in a Panel
        // so it slots into its parent Group's layout. The Panel's overflow
        // override matches the leaf case so scroll containment is consistent.
        children.push(
          <RrpPanel
            key={c.id}
            id={c.id}
            minSize="15%"
            className="flex flex-col"
            style={{ overflow: 'hidden' }}
          >
            {renderNode(c, false)}
          </RrpPanel>,
        )
      }
    })
    return (
      <RrpGroup
        key={node.id}
        id={node.id}
        orientation={orientation}
        defaultLayout={defaultLayout}
        onLayoutChanged={(layout) => {
          // Library calls this after pointer release. layout is a map of
          // panel id → percent (0..100). Convert back to an ordered
          // ratios[] aligned with node.children, fall back to the prior
          // ratio when a panel id is missing from the report.
          if (!tab) return
          const newRatios = node.children.map((c, i) => {
            const id = c.kind === 'leaf' ? c.paneId : c.id
            const pct = layout[id]
            return typeof pct === 'number'
              ? pct / 100
              : node.ratios[i] ?? 1 / node.children.length
          })
          onUpdateRatios(tab.id, node.id, newRatios)
        }}
        style={{ flex: 1, minHeight: 0, minWidth: 0 }}
      >
        {children}
      </RrpGroup>
    )
  }

  return renderNode(tab.layout, false)
}

function App() {
  // i18n hook: triggers re-render on languageChanged so the tray-sync
  // effect below picks up the new language. `tr` covers the few
  // strings rendered inline in App() itself (empty-chat hero) plus
  // the preset/keybinding catalogs handed to <SettingsView>; deeper
  // components have their own useTranslation() calls.
  const { i18n: i18nInstance, t: tr } = useTranslation([
    'chat',
    'common',
    'settings',
    // PR4 chunk 5: cross-account resume prompt uses account:* keys.
    'account',
    // Phase 2 i18n: every modal lives under modals:*. Some App-level
    // JSX (theme picker, quick pickers, color picker, ...) reaches into
    // them too, so the App's tr needs the namespace bound.
    'modals',
    // Used by App-level prompts dispatch (chrome:notices2.*) and by the
    // EXTERNAL_SHORTCUTS / status-bar labels that App composes.
    'chrome',
  ])

  // Mirror the active language into the OS tray menu. Runs on mount
  // and on every language change. Fire-and-forget; failures degrade
  // gracefully (the tray keeps its previous labels). The labels come
  // from translation keys, so adding more languages later doesn't
  // require any tray-side change.
  useEffect(() => {
    const sync = () => {
      invoke('glyph_update_tray_labels', {
        show: i18nInstance.t('chrome:tray.show'),
        newSession: i18nInstance.t('chrome:tray.newSession'),
        quit: i18nInstance.t('chrome:tray.quit'),
      })
        .then(() =>
          console.info('[glyph tray locale] sync ok', {
            language: i18nInstance.language,
          })
        )
        .catch((e) =>
          console.error('[glyph tray locale] sync failed:', e)
        )
    }
    sync()
    i18nInstance.on('languageChanged', sync)
    return () => {
      i18nInstance.off('languageChanged', sync)
    }
  }, [i18nInstance])

  // Keep `cachedSourceInnerSize` (module-level) populated so the drag-
  // out pop-out paths can pass the source window's size to the spawn
  // command without paying a Tauri IPC round-trip per gesture. The
  // refresh on resize uses the browser's `resize` event which fires
  // for both user-driven and programmatic resizes — both keep the
  // cache honest. Initial fill is fire-and-forget; if it fails the
  // pop-out paths just spawn at the Rust-side 900x700 fallback (and
  // log a warning), which is the same behavior we had before caching.
  useEffect(() => {
    void refreshSourceInnerSizeCache()
    const onResize = () => {
      void refreshSourceInnerSizeCache()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const [sessions, setSessions] = useState<Session[]>(() => [newSession(1)])
  // Phase 0.5 PR4: full accounts.json shape held at App level so the
  // per-tab indicator (chunk 2), window-chrome switcher (chunk 3), and
  // per-empty-tab pill (chunk 4) all consume the same source of truth.
  // Loaded once on mount via glyph_list_accounts and refreshed when the
  // Settings > Accounts pane emits glyph:accounts-changed (after
  // add/remove/recolor/set-default/set-window-account).
  // Account shape kept in sync with AccountModalAccount (lastKnown
  // required, inner fields optional) — the bell-icon modal consumes
  // this array verbatim, so the local state must satisfy that prop
  // contract without an unsafe cast at the call site.
  const [accountsFile, setAccountsFile] = useState<{
    accounts: AccountModalAccount[]
    defaultAccountId: string | null
    perWindowAccount: Record<string, string>
  } | null>(null)
  const accountColorById = useMemo(() => {
    const m: Record<string, string> = {}
    if (accountsFile) for (const a of accountsFile.accounts) m[a.id] = a.color
    return m
  }, [accountsFile])
  // Which account this window has bound as its default (for new-tab
  // inheritance + the window-chrome switcher chip). Derived in render
  // from accountsFile + the current window's label; the actual mutator
  // is glyph_set_window_account, called from the switcher.
  const currentWindowLabel = useMemo(() => getCurrentWebviewWindow().label, [])
  const currentWindowAccountId = useMemo(() => {
    if (!accountsFile) return null
    return (
      accountsFile.perWindowAccount[currentWindowLabel] ??
      accountsFile.defaultAccountId ??
      null
    )
  }, [accountsFile, currentWindowLabel])
  // Mirror into the module-level slot newSession() reads from so
  // freshly-created tabs immediately carry the correct accountId in
  // React state. Without this, the dot wouldn't appear on a brand-new
  // tab until the next app launch (when fromPersisted would pick up
  // the disk-stamped value).
  useEffect(() => {
    __currentWindowAccountIdForNewSession = currentWindowAccountId ?? undefined
  }, [currentWindowAccountId])
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const f = await invoke<typeof accountsFile>('glyph_list_accounts')
        if (cancelled || !f) return
        setAccountsFile(f)
        console.info('[glyph account] accounts loaded', {
          count: f.accounts.length,
          windowDefault:
            f.perWindowAccount[currentWindowLabel] ?? f.defaultAccountId,
        })
      } catch (e) {
        console.warn('[glyph account] accounts load failed', e)
      }
    }
    void load()
    let un: UnlistenFn | null = null
    void listen<unknown>('glyph:accounts-changed', () => {
      void load()
    }).then((u) => {
      if (cancelled) u()
      else un = u
    })
    return () => {
      cancelled = true
      un?.()
    }
  }, [currentWindowLabel])
  // Composer history per workspace. Loaded once on mount from history.json
  // (handled by the effect below), then mutated locally on every submit and
  // saved back debounced. Read by Composer's Up/Down nav and by
  // HistorySearchModal (Ctrl+R). Per-workspace because terminal history is
  // tied to a project's working directory - matches bash semantics where
  // `cd ~/project && bash` gets its own ~/.bash_history slot in spirit.
  const [historyByWorkspace, setHistoryByWorkspace] = useState<
    Record<string, HistoryEntry[]>
  >({})
  // Guard against the initial render saving an empty map over the on-disk
  // history before load_history completes. Flipped to true once the load
  // resolves; the save effect early-returns until then.
  const historyLoadedRef = useRef(false)
  // Ctrl+R reverse-search modal visibility. When true, HistorySearchModal
  // overlays the chat and Composer keyboard handling is suspended until the
  // user picks or Esc-cancels.
  const [historySearchOpen, setHistorySearchOpen] = useState(false)

  // PR4 chunk 5: cross-account resume prompt. Set by handleOpenArchived
  // when the archived session's accountId doesn't match the current
  // window's account. Cleared when the user picks Switch / Fresh /
  // Cancel. Null = no prompt active.
  const [crossAccountResume, setCrossAccountResume] = useState<{
    entryUid: string
    archivedAcctId: string
    currentAcctId: string | null
  } | null>(null)

  // Current git branch for the active workspace (statusline segment). null
  // when the workspace isn't a git repo or before the first probe lands.
  // Refreshed on workspace change AND every 15s while the app is focused,
  // so a user who runs `git checkout` in another terminal sees the change
  // reflected in the statusline within a short window without us shelling
  // out on every render.
  const [gitBranch, setGitBranch] = useState<string | null>(null)

  // Cached workspace-files index for the `@`-typeahead picker. Populated
  // by a single recursive scan on workspace change (plus any addedDirs
  // from the active session) and held in memory until the workspace
  // changes. We don't poll - file creation between picks is rare enough
  // that a hint to use the sidebar's "refresh" or to re-pick the
  // workspace is cheaper than continuous re-scans. `truncated` indicates
  // the backend hit its WORKSPACE_FILES_MAX cap (huge monorepos).
  const [workspaceFiles, setWorkspaceFiles] = useState<{
    files: string[]
    truncated: boolean
    total: number
  }>({ files: [], truncated: false, total: 0 })

  // Load on mount. The backend returns null when history.json doesn't exist
  // (first launch on this machine); we hydrate an empty map and flip the
  // load-guard so the save effect can start writing. Hydration is one-shot
  // by design - we never re-load from disk during the session because we're
  // the only writer.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph history] invoke load_history')
        const raw = await invoke<{
          version?: number
          workspaces?: Record<string, HistoryEntry[]>
        } | null>('load_history')
        if (cancelled) return
        if (raw && raw.workspaces && typeof raw.workspaces === 'object') {
           
          console.info('[glyph history] hydrated', {
            workspaces: Object.keys(raw.workspaces).length,
            totalEntries: Object.values(raw.workspaces).reduce(
              (acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0),
              0
            ),
          })
          setHistoryByWorkspace(raw.workspaces)
        } else {
           
          console.info('[glyph history] empty / first launch')
        }
      } catch (e) {
         
        console.error('[glyph history] load failed:', e)
      } finally {
        historyLoadedRef.current = true
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Debounced save. 500ms after the last mutation we write the entire map
  // back to disk via the atomic temp+rename Tauri command. The load-guard
  // prevents the first render (with an empty map) from clobbering the file
  // before hydration completes.
  useEffect(() => {
    if (!historyLoadedRef.current) return
    const t = setTimeout(() => {
      const payload = { version: 1, workspaces: historyByWorkspace }
       
      console.info('[glyph history] invoke save_history', {
        workspaces: Object.keys(historyByWorkspace).length,
      })
      invoke('save_history', { history: payload }).catch((e) => {
         
        console.error('[glyph history] save failed:', e)
      })
    }, 500)
    return () => clearTimeout(t)
  }, [historyByWorkspace])

  // (Git-branch refresh + workspace-files loader live AFTER `cwd` and
  // `active` are declared - see further down in App() - so the dep arrays
  // don't reference them in the temporal dead zone.)

  // Archive of closed sessions that had at least one claude exchange (i.e.
  // their claudeSessionId got assigned). /resume opens ResumePickerModal
  // which lists this array and lets the user spawn a fresh tab seeded with
  // an archived session's claudeSessionId + message history. Persisted to
  // state.json alongside the open `sessions` array.
  const [archivedSessions, setArchivedSessions] = useState<Session[]>([])
  const [resumePickerOpen, setResumePickerOpen] = useState(false)
  const [activeUid, setActiveUid] = useState<string>(() => sessions[0].uid)
  // Observability for session switching (rule 14). Watch activeUid for
  // transitions — this keeps setActiveUid as a bare useState setter so
  // react-hooks/exhaustive-deps still treats it as a stable reference.
  const prevActiveUidRef = useRef(activeUid)
  useEffect(() => {
    if (prevActiveUidRef.current !== activeUid) {
      console.info('[glyph session] switch active', {
        from: prevActiveUidRef.current,
        to: activeUid,
      })
      prevActiveUidRef.current = activeUid
    }
  }, [activeUid])

  // Step 3a: layout overrides per tab. Empty in single-leaf mode (every
  // tab inherits the default leaf-of-its-session layout). When step 3b's
  // splitPane action lands, it writes a container layout into this map
  // under the tab id; the tabs useMemo below reads it back.
  //
  // We keep this *separate* from sessions[] so tab-level metadata (name,
  // color, muted, pinned) continues to flow from Session unchanged — the
  // only thing tabLayouts owns is the layout tree itself + per-tab
  // active/zoom state. Step 3c persists this slot as the v2 on-disk
  // contract.
  const [tabLayouts, setTabLayouts] = useState<Record<TabId, TabLayoutOverride>>({})

  // Garbage-collect tabLayouts entries whose tab/session no longer exists
  // (closed tabs, popped-out tabs). Defensive — keeps the override map
  // from leaking. Returns prev unchanged when nothing to drop so we
  // don't trigger a render storm.
  useEffect(() => {
    const liveIds = new Set(sessions.map((s) => s.uid))
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: GC pass over the tabLayouts override map; updater returns prev unchanged when nothing was dropped so React bails out.
    setTabLayouts((prev) => {
      let changed = false
      const next: Record<TabId, TabLayoutOverride> = {}
      for (const [id, override] of Object.entries(prev)) {
        if (liveIds.has(id)) {
          next[id] = override
        } else {
          changed = true

          console.info('[panes runtime] gc tabLayout', { tabId: id })
        }
      }
      return changed ? next : prev
    })
  }, [sessions])

  // Step 3c orphan-promote: a session marked as a secondary pane
  // (parentTabId set) whose parent tab is gone OR whose parent's layout
  // doesn't reference this pane is an orphan. Strip parentTabId so the
  // pane surfaces as its own tab — preserves the conversation rather than
  // leaving an invisible-but-billed session in `sessions[]`. React 18
  // batches the load's setSessions + setTabLayouts so this effect never
  // sees a half-loaded state mid-render.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: orphan-promote pass strips parentTabId from sessions whose parent tab/layout is gone; updater returns prev unchanged when no orphans found so React bails out.
    setSessions((prev) => {
      let changed = false
      const next = prev.map((s) => {
        if (!s.parentTabId) return s
        const override = tabLayouts[s.parentTabId]
        const referenced =
          override !== undefined &&
          layoutReferencesPane(override.layout, s.uid)
        if (referenced) return s
        changed = true
         
        console.info('[panes runtime] orphan-promote', {
          paneUid: s.uid,
          parentTabId: s.parentTabId,
          reason: override ? 'pane not in layout' : 'no tabLayouts entry',
        })
        const promoted = { ...s }
        delete promoted.parentTabId
        return promoted
      })
      return changed ? next : prev
    })
  }, [sessions, tabLayouts])

  // Step 2: derive the tab-shaped view from sessions[]. Step 3a: layouts
  // come from `tabLayouts[s.uid]` when an override exists, else fall
  // back to the single-leaf default. With no overrides today this is
  // still a 1:1 derivation; step 3b populates overrides on split.
  // Step 3b: filter to primaries (no parentTabId) so secondary panes don't
  // surface as their own tabs. tabSessions[] is the strip-visible subset
  // shared with TabStrip + tab-cycle. Layout for each tab is the override
  // when set, else the single-leaf default.
  const tabSessions = useMemo(
    () => sessions.filter((s) => !s.parentTabId),
    [sessions],
  )
  const tabs: Tab[] = useMemo(
    () =>
      tabSessions.map((s) => {
        const override = tabLayouts[s.uid]
        return {
          id: s.uid,
          name: s.title,
          color: s.color ?? undefined,
          pinned: s.pinned,
          muted: s.muted,
          archivedAt: s.archivedAt,
          layout: override?.layout ?? { kind: 'leaf', paneId: s.uid },
          activePaneId: override?.activePaneId ?? s.uid,
          zoomedPaneId: override?.zoomedPaneId ?? null,
        }
      }),
    [tabSessions, tabLayouts],
  )
  // activeTabId is the *tab* that contains activeUid. For primaries
  // (the common case) tab.id === activeUid. For secondary panes we look
  // up the pane's parentTabId.
  const activeTabId: TabId = useMemo(() => {
    const live = sessions.find((s) => s.uid === activeUid)
    return live?.parentTabId ?? activeUid
  }, [sessions, activeUid])
  const activeTab: Tab | null = tabs.find((t) => t.id === activeTabId) ?? null

  // Rule-14 observability: log the derived shape on every *meaningful*
  // change so a future reader (or a bug report) can confirm tabs[] tracks
  // sessions[] without drift. Originally fired on every `[tabs, activeTabId,
  // tabLayouts]` reference change — that was firing 30+ times per turn
  // (every assistant chunk / tool_result / token tick rebuilds `sessions`
  // and downstream useMemos), drowning the console in identical lines.
  // Yoav flagged the spam 2026-05-21. Now we keep a ref-cached signature
  // string and only log when it actually shifts; the log still confirms
  // drift but stops being background hum.
  const lastPanesDerivedSigRef = useRef<string>('')
  useEffect(() => {
    const sample = tabs.slice(0, 3).map((t) => ({
      id: t.id,
      leaf: t.layout.kind === 'leaf' ? t.layout.paneId : 'container',
    }))
    const signature = JSON.stringify({
      tabCount: tabs.length,
      activeTabId,
      overrideCount: Object.keys(tabLayouts).length,
      sample,
    })
    if (signature === lastPanesDerivedSigRef.current) return
    lastPanesDerivedSigRef.current = signature
    console.info('[panes runtime] derived', {
      tabCount: tabs.length,
      activeTabId,
      overrideCount: Object.keys(tabLayouts).length,
      sample,
    })
  }, [tabs, activeTabId, tabLayouts])

  const [bypassConfirmFor, setBypassConfirmFor] = useState<string | null>(null)
  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  // Unified context-menu state. One menu open at a time; every right-click
  // site (tab strip, workspace chip, file tree, sidebar sessions, logo)
  // calls openContextMenu(e, items, source) which sets this and lets the
  // shared <ContextMenuShell> render it. See
  // _plans/2026-05-17-unified-context-menu.md.
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const openContextMenu = useCallback(
    (e: React.MouseEvent, items: ContextMenuItem[], source: string) => {
      openContextMenuAt(e, items, source, setContextMenu)
    },
    [],
  )
  const [quickPicker, setQuickPicker] = useState<
    'model' | 'effort' | 'permissions' | null
  >(null)
  // Transient PTY modal (Phase 2.5): set this to open a popup terminal for a
  // single command (e.g. /login). The modal auto-closes when the spawned
  // process exits successfully; the user can also close manually via Esc or
  // the × button. Used only for the small set of commands that can't be done
  // through the chat-prompt / filesystem / system-call backends.
  const [transientPty, setTransientPty] = useState<{
    title: string
    command: string
    args: string[]
    onSuccess?: () => void
  } | null>(null)
  const [initModalOpen, setInitModalOpen] = useState(false)
  // Glyph-level settings (theme, future: font size, keybindings...). Loaded
  // from disk once on mount, written back whenever the user changes one.
  const [glyphSettings, setGlyphSettings] = useState<GlyphSettings>(
    DEFAULT_GLYPH_SETTINGS
  )
  const [themePickerOpen, setThemePickerOpen] = useState(false)
  // Resolved appearance ('light'|'dark') of the currently active theme. Used
  // for the header sun/moon toggle and any other UI that needs a binary
  // light/dark fact regardless of which sibling theme is picked. Updated
  // by the effect below in response to both the user's themeId change AND
  // OS prefers-color-scheme flips when themeAutoPair is set.
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
    const resolved = resolveThemeId(
      DEFAULT_GLYPH_SETTINGS.themeId,
      DEFAULT_GLYPH_SETTINGS.themeAutoPair
    )
    return findBundledTheme(resolved)?.appearance ?? 'light'
  })

  // PR2: user-defined themes loaded from app_local_data_dir/themes/ at mount.
  // Hydrated by the effect just below the settings-load effect. The picker
  // grid in SettingsView and the /theme QuickPicker read from BUNDLED_THEMES
  // PLUS this array so user themes appear alongside bundled. Empty until the
  // first hydration completes (lazy-user safe: the picker just shows bundled).
  const [userThemes, setUserThemes] = useState<ThemeMeta[]>([])
  // Editor modal state. `null` = closed; otherwise carries the theme being
  // edited (undefined `initialTheme` = creating a new one from a fork of the
  // currently active theme).
  const [themeEditorState, setThemeEditorState] = useState<{
    initialTheme: ThemeMeta | undefined
  } | null>(null)
  // PR-polish: deep-link install confirmation state. Set by the
  // onOpenUrl handler when a glyph://theme/install?url=… arrives;
  // ThemeInstallConfirm reads it and renders the Glyph-styled confirm
  // modal. null = no install pending. The state lives outside the
  // handler closure so subsequent deep-link arrivals (while a prompt
  // is already open) can replace the pending URL safely.
  const [pendingThemeInstall, setPendingThemeInstall] = useState<{
    fetchUrl: string
    triggerUrl: string
  } | null>(null)
  const [keybindingsModalOpen, setKeybindingsModalOpen] = useState(false)
  const [statuslineModalOpen, setStatuslineModalOpen] = useState(false)
  const [renameModalOpen, setRenameModalOpen] = useState(false)
  const [goalModalOpen, setGoalModalOpen] = useState(false)
  const [branchPickerOpen, setBranchPickerOpen] = useState(false)
  const [skillsEditorOpen, setSkillsEditorOpen] = useState(false)
  const [pluginsModalOpen, setPluginsModalOpen] = useState(false)
  const [agentsEditorOpen, setAgentsEditorOpen] = useState(false)
  const [createAgentOpen, setCreateAgentOpen] = useState(false)
  // Per-tab UX state. `tabRenamingUid` controls which tab is showing the
  // inline rename input (from double-click or context-menu rename).
  // `tabColorPickerUid` opens the dedicated color picker modal. The tab
  // context menu itself is a NATIVE OS popup, built and shown imperatively
  // in TabStrip's onContextMenu handler via @tauri-apps/api/menu, so it
  // can extend past the WebView's clipping bounds.
  const [tabRenamingUid, setTabRenamingUid] = useState<string | null>(null)
  const [tabColorPickerUid, setTabColorPickerUid] = useState<string | null>(null)
  // Global command palette (Cmd+K) and session quick-switcher (Cmd+P).
  // Both are opened by keyboard shortcuts and dismissed on Esc / pick /
  // backdrop click. Built on the same modal pattern as ColorPickerModal.
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [sessionSwitcherOpen, setSessionSwitcherOpen] = useState(false)
  const [hooksModalOpen, setHooksModalOpen] = useState(false)
  // Glyph Settings (PR-1 spine - see _plans/2026-05-16-glyph-settings.md).
  // The view is mounted as a fixed-position overlay (z-30) when this is
  // true. Opened via the header gear icon or Ctrl+, ; closed via Esc,
  // the in-view X button, or repeated Ctrl+, .
  const [showSettings, setShowSettings] = useState(false)
  // Observability for settings open/close (rule 14). Watch instead of
  // wrapping the setter so it stays a stable useState reference.
  const prevShowSettingsRef = useRef(showSettings)
  useEffect(() => {
    if (prevShowSettingsRef.current !== showSettings) {
      console.info('[glyph settings] visibility change', { next: showSettings })
      prevShowSettingsRef.current = showSettings
    }
  }, [showSettings])
  // PR-4: bootstrap state for opening Settings from deep links /
  // shortcuts. Ctrl+Shift+R sets initialCategory='diagnostics' +
  // resetArmed=true so the user lands on the right pane with the
  // destructive action one click away. Both clear themselves when
  // SettingsView consumes them (read once at mount).
  const [settingsInitialCategory, setSettingsInitialCategory] = useState<
    string | null
  >(null)
  const [settingsResetArmed, setSettingsResetArmed] = useState(false)
  // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md): feature-gap list
  // surfaced by the drift detector. Hydrated from disk on mount, appended
  // to as the Rust side emits sdk:feature_gap_added. One list per Glyph
  // window (not per session) — gaps are global Claude-capability deltas,
  // not per-conversation state.
  const [featureGaps, setFeatureGaps] = useState<FeatureGap[]>([])
  // Phase 5 (_plans/2026-05-21-phase5-safety-nets.md): cached claude
  // version info from the startup preflight. Hydrated once on mount; the
  // backend writes it asynchronously after `claude --version` returns, so
  // the first read may come back with `installed=null` (status=Unknown).
  // We retry once after a short delay to cover that race. After that,
  // the UI just shows the last cached value — claude version doesn't
  // change mid-launch.
  const [claudeVersionInfo, setClaudeVersionInfo] =
    useState<ClaudeVersionInfo | null>(null)
  // Latch: per-launch flag so the mismatch notice fires at most once
  // across all sessions in this Glyph instance. Ref because we don't
  // want re-renders to clear it.
  const versionNoticeShownThisLaunchRef = useRef(false)
  // Refs that mirror state for the sdk:result listener registered on
  // mount. The listener can't capture `claudeVersionInfo` / `glyphSettings`
  // directly because those values are stale after the closure forms —
  // refs always read the latest values when fired.
  const claudeVersionInfoRef = useRef<ClaudeVersionInfo | null>(null)
  const glyphSettingsRef = useRef<GlyphSettings | null>(null)
  // Cache of the resolved ~/.claude home dir. Populated lazily the first
  // time a filesystem-editor command runs (/config, /skills-editor,
  // /plugin, /mcp) so we don't pay the invoke roundtrip until needed.
  // null = not yet fetched; '' = fetched but missing (~/.claude doesn't
  // exist - claude probably not installed).
  const [claudeHome, setClaudeHome] = useState<string | null>(null)

  // ── In-session find (Ctrl+F) ──────────────────────────────────────────
  // Search is a transient UI mode on top of the active session - NOT
  // persisted, NOT shared across tabs. Switching tabs clears it. State
  // lives here in App so the bar (controlled component) and the bubble
  // renderers (highlights) both read from one source of truth.
  //
  // See _plans/2026-05-16-in-session-search.md for the design.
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

  // Tracks whether the initial load has finished. The persistence effect
  // below uses this to avoid writing DEFAULT_GLYPH_SETTINGS back to disk
  // before the on-disk value has been read in.
  const settingsLoadedRef = useRef(false)

  // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md): hydrate the
  // gap list from disk on first mount so the Settings view + top-bar
  // pill have authoritative state without waiting for the next
  // sdk:feature_gap_added emission.
  useEffect(() => {
    let cancelled = false
    invoke<FeatureGapsBlob>('glyph_list_feature_gaps')
      .then((blob) => {
        if (cancelled) return
        console.info('[drift gaps] hydrated', { count: blob.gaps.length })
        setFeatureGaps(blob.gaps)
      })
      .catch((e) => {
        console.warn('[drift gaps] hydrate failed', e)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Phase 5: keep the refs read by the sdk:result version-mismatch
  // listener current. Cheap (one assignment per relevant render).
  useEffect(() => {
    claudeVersionInfoRef.current = claudeVersionInfo
  }, [claudeVersionInfo])
  useEffect(() => {
    glyphSettingsRef.current = glyphSettings
  }, [glyphSettings])

  // Phase 5: hydrate claude version info. The backend writes it after
  // the startup preflight finishes (`claude --version` shell-out), so
  // the first read sometimes lands too early — we retry after 2s if
  // the first attempt came back installed=null. After that the result
  // is stable for the rest of this launch.
  useEffect(() => {
    console.info('[harness version] effect mounted — starting hydration')
    let cancelled = false
    let attempts = 0
    let resolved = false
    const MAX_ATTEMPTS = 12
    const INTERVAL_MS = 1500
    const FALLBACK_AFTER_TIMEOUT: ClaudeVersionInfo = {
      installed: null,
      testedAgainst: '?',
      status: 'unknown',
    }
    // CRITICAL fix from earlier-loading-forever bug: setState on EVERY
    // successful invoke, even when installed=null. That way the UI
    // moves out of "Loading…" the instant the backend responds (showing
    // "Could not detect" briefly during the preflight race), and the
    // poll keeps running underneath until installed lands. Previous
    // version only setState on installed!=null, which left users stuck
    // on Loading whenever preflight took >1s.
    const attempt = async (): Promise<boolean> => {
      attempts += 1
      try {
        const info = await invoke<ClaudeVersionInfo>('glyph_get_claude_version')
        if (cancelled) return true
        setClaudeVersionInfo(info)
        if (info.installed == null) {
          console.info('[harness version] hydrated (pending preflight)', {
            attempt: attempts,
            info,
          })
          return false
        }
        console.info('[harness version] hydrated', { attempt: attempts, info })
        resolved = true
        return true
      } catch (e) {
        console.warn('[harness version] hydrate failed', {
          attempt: attempts,
          error: e,
        })
        return false
      }
    }
    void attempt().then((done) => {
      if (cancelled || done) return
      const intervalId = setInterval(() => {
        if (cancelled || resolved) {
          clearInterval(intervalId)
          return
        }
        if (attempts >= MAX_ATTEMPTS) {
          console.warn('[harness version] gave up after max attempts', {
            attempts,
          })
          clearInterval(intervalId)
          setClaudeVersionInfo(FALLBACK_AFTER_TIMEOUT)
          return
        }
        void attempt().then((doneNow) => {
          if (doneNow) clearInterval(intervalId)
        })
      }, INTERVAL_MS)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Load persisted settings on first mount + apply the theme to <html>.
  // Hardened in PR-1 of the Settings system: corrupt JSON triggers a
  // backup before falling back to defaults; a schema-version mismatch
  // triggers a migration backup before the in-memory upgrade is saved.
  // Both backup actions are namespaced under [glyph settings] (rule 14).
  useEffect(() => {
    let cancelled = false
    console.info('[glyph backend] invoke load_glyph_settings')
    invoke<string | null>('load_glyph_settings')
      .then(async (raw) => {
        if (cancelled) return
        if (raw) {
          let parsed: Partial<GlyphSettings> | null
          try {
            parsed = JSON.parse(raw) as Partial<GlyphSettings>
          } catch (e) {
            console.warn('[glyph settings] corrupt file detected', { error: e })
            try {
              console.info('[glyph backend] invoke glyph_backup_corrupt_settings')
              const backupPath = await invoke<string>(
                'glyph_backup_corrupt_settings'
              )
              console.info('[glyph settings] corrupt-file backup written', {
                backupPath,
              })
            } catch (bErr) {
              console.error(
                '[glyph settings] corrupt-file backup failed',
                bErr
              )
            }
            applyTheme(
              DEFAULT_GLYPH_SETTINGS.themeId,
              DEFAULT_GLYPH_SETTINGS.themeAutoPair,
              DEFAULT_GLYPH_SETTINGS.themeLightnessOffset,
              DEFAULT_GLYPH_SETTINGS.appearance?.accentColor
            )
            applyAppearance(DEFAULT_GLYPH_SETTINGS.appearance)
            applyTypography(DEFAULT_GLYPH_SETTINGS.typography)
            applyLayout(DEFAULT_GLYPH_SETTINGS.layout)
            settingsLoadedRef.current = true
            return
          }
          const incomingVersion =
            typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 0
          if (incomingVersion < CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION) {
            console.info('[glyph settings] schema migrating', {
              from: incomingVersion,
              to: CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION,
            })
            try {
              console.info(
                '[glyph backend] invoke glyph_backup_settings_for_migration'
              )
              const backupPath = await invoke<string>(
                'glyph_backup_settings_for_migration'
              )
              console.info('[glyph settings] migration backup written', {
                backupPath,
              })
            } catch (bErr) {
              // Non-fatal - proceed with migration even if the backup
              // copy failed (the original file is still on disk; the
              // worst case is no rollback artifact).
              console.warn(
                '[glyph settings] migration backup failed',
                bErr
              )
            }
          }
          // PR1a schema-2 migration: the legacy `theme: 'light'|'dark'|'auto'`
          // field is replaced by `themeId` + optional `themeAutoPair`. Read
          // via untyped access since the field no longer exists on the
          // GlyphSettings type. The fall-through default ('auto') matches
          // pre-PR behavior so settings files written before the field was
          // populated still produce sensible output.
          const legacyTheme = (
            parsed as { theme?: 'light' | 'dark' | 'auto' }
          ).theme
          const hasNewThemeId =
            typeof (parsed as { themeId?: unknown }).themeId === 'string'
          if (!hasNewThemeId && legacyTheme !== undefined) {
            if (legacyTheme === 'light') {
              ;(parsed as { themeId?: string }).themeId = 'glyph-light'
              ;(parsed as { themeAutoPair?: ThemeAutoPair }).themeAutoPair =
                undefined
            } else if (legacyTheme === 'dark') {
              ;(parsed as { themeId?: string }).themeId = 'glyph-dark'
              ;(parsed as { themeAutoPair?: ThemeAutoPair }).themeAutoPair =
                undefined
            } else {
              // 'auto' or anything unexpected -> Glyph default pair.
              ;(parsed as { themeId?: string }).themeId = FALLBACK_THEME_ID
              ;(parsed as { themeAutoPair?: ThemeAutoPair }).themeAutoPair = {
                ...DEFAULT_THEME_AUTO_PAIR,
              }
            }
            console.info('[glyph settings] migrated theme -> themeId', {
              from: legacyTheme,
              to: (parsed as { themeId?: string }).themeId,
              autoPair: (parsed as { themeAutoPair?: ThemeAutoPair })
                .themeAutoPair,
            })
            // Strip the dead field so it doesn't get re-saved.
            delete (parsed as { theme?: unknown }).theme
          }
          // Migrate the legacy `catppuccin-mocha` preset reference if any
          // user has it pinned in claudePins - no-op for the theme system,
          // but the preset's PATCH is now { themeId: 'catppuccin-mocha' }
          // instead of { theme: 'dark', accentColor: '#cba6f7' }, so settings
          // files don't carry the lie forward (see preset rewrite below).
          // Per the council's "fix the catppuccin-mocha lie" point.
          // One-shot strip of the legacy System-B `savedBounds` field
          // from `window`. Owned by tauri-plugin-window-state now; leaving
          // it in place would be dead data re-saved on every settings
          // write. Logged once so transcripts show the migration.
          if (
            parsed.window &&
            typeof parsed.window === 'object' &&
            'savedBounds' in parsed.window
          ) {
            delete (parsed.window as { savedBounds?: unknown }).savedBounds
            console.info(
              '[glyph settings] stripped legacy window.savedBounds (plugin owns persistence now)'
            )
          }
          // Shallow-merge top-level, then deep-merge nested objects so an
          // older saved file missing newer nested fields (e.g. statusBar
          // added after theme, appearance added in PR-1) still resolves
          // to a complete config rather than overwriting the new defaults
          // with undefined.
          const merged: GlyphSettings = {
            ...DEFAULT_GLYPH_SETTINGS,
            ...parsed,
            schemaVersion: CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION,
            statusBar: {
              ...DEFAULT_STATUS_BAR,
              ...(parsed.statusBar ?? {}),
            },
            appearance: {
              ...DEFAULT_APPEARANCE,
              ...(parsed.appearance ?? {}),
            },
            typography: {
              ...DEFAULT_TYPOGRAPHY,
              ...(parsed.typography ?? {}),
            },
            layout: {
              ...DEFAULT_LAYOUT,
              ...(parsed.layout ?? {}),
            },
            composer: {
              ...DEFAULT_COMPOSER,
              ...(parsed.composer ?? {}),
            },
            defaults: {
              ...DEFAULT_SESSION_DEFAULTS,
              ...(parsed.defaults ?? {}),
            },
            codeViewer: {
              ...DEFAULT_CODE_VIEWER,
              ...(parsed.codeViewer ?? {}),
            },
            window: {
              ...DEFAULT_WINDOW,
              ...(parsed.window ?? {}),
            },
            // Phase 1 trust floor: privacy section is optional on disk
            // (matches the deep-merge pattern for every other section).
            // Missing values fall through to DEFAULT_PRIVACY so users
            // on older settings files pick up the new toggles with the
            // safe defaults — passive update check on, send toggles off.
            privacy: {
              ...DEFAULT_PRIVACY,
              ...(parsed.privacy ?? {}),
            },
            // PR-3.5: keybindings is a sparse map of overrides. Deep
            // merge means "user's overrides take precedence, missing
            // entries fall through to DEFAULT_KEYBINDINGS at lookup
            // time" - we don't pre-fill the saved JSON with defaults.
            keybindings: {
              ...(parsed.keybindings ?? {}),
            },
          }
          setGlyphSettings(merged)
          applyTheme(
            merged.themeId,
            merged.themeAutoPair,
            merged.themeLightnessOffset,
            merged.appearance?.accentColor
          )
          applyAppearance(merged.appearance)
          applyTypography(merged.typography)
          applyLayout(merged.layout)
          applyWindow(merged.window)
          // Window size/position restore is owned by tauri-plugin-window-state
          // (Rust). The plugin's restore-on-creation fires before this effect
          // runs - nothing to do here. The `rememberWindowState` toggle is
          // honored at next launch via the plugin's denylist; see
          // src-tauri/src/lib.rs::read_remember_window_state_at_boot.
          applyLanguage(merged.language)
          console.info('[glyph settings] loaded', {
            schemaVersion: merged.schemaVersion,
            themeId: merged.themeId,
            themeAutoPair: merged.themeAutoPair,
            themeLightnessOffset: merged.themeLightnessOffset,
            accent: merged.appearance?.accentColor,
            typography: merged.typography,
            layout: merged.layout,
            composer: merged.composer,
            defaults: merged.defaults,
            codeViewer: merged.codeViewer,
            window: merged.window,
            language: merged.language,
          })
        } else {
          applyTheme(
            DEFAULT_GLYPH_SETTINGS.themeId,
            DEFAULT_GLYPH_SETTINGS.themeAutoPair,
            DEFAULT_GLYPH_SETTINGS.themeLightnessOffset,
            DEFAULT_GLYPH_SETTINGS.appearance?.accentColor
          )
          applyAppearance(DEFAULT_GLYPH_SETTINGS.appearance)
          applyTypography(DEFAULT_GLYPH_SETTINGS.typography)
          applyLayout(DEFAULT_GLYPH_SETTINGS.layout)
          applyLanguage(DEFAULT_GLYPH_SETTINGS.language)
          console.info('[glyph settings] no saved file - using defaults')
        }
        settingsLoadedRef.current = true
      })
      .catch((e) => {
        console.error('[glyph settings] load_glyph_settings failed', e)
        applyTheme(
          DEFAULT_GLYPH_SETTINGS.themeId,
          DEFAULT_GLYPH_SETTINGS.themeAutoPair,
          DEFAULT_GLYPH_SETTINGS.themeLightnessOffset,
          DEFAULT_GLYPH_SETTINGS.appearance?.accentColor
        )
        applyAppearance(DEFAULT_GLYPH_SETTINGS.appearance)
        applyTypography(DEFAULT_GLYPH_SETTINGS.typography)
        applyLayout(DEFAULT_GLYPH_SETTINGS.layout)
        settingsLoadedRef.current = true
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Phase 1 trust floor — Day 11–12: app-level startup update check.
  // Fires once, after first paint, gated by privacy.autoUpdateCheck so
  // the toggle is more than a UI promise — it actually controls whether
  // a network call leaves the app at boot. If autoUpdateApply === 'auto'
  // and an update was found, we kick off the install immediately so
  // background-install users get the silent UX their setting names.
  // Errors are logged but never block — the rest of the app stays usable
  // when the manifest is unreachable or unsigned. The Settings →
  // Privacy & updates panel re-shows whatever the user opens it next.
  const startupUpdateCheckRanRef = useRef(false)
  useEffect(() => {
    if (startupUpdateCheckRanRef.current) return
    if (!settingsLoadedRef.current) return
    const privacy = glyphSettings.privacy ?? DEFAULT_PRIVACY
    if (!privacy.autoUpdateCheck) {
      console.info('[trust updater] startup check skipped (toggle off)')
      startupUpdateCheckRanRef.current = true
      return
    }
    startupUpdateCheckRanRef.current = true
    console.info('[trust updater] startup check start')
    invoke<{ version: string; currentVersion: string } | null>(
      'trust_check_for_update'
    )
      .then((info) => {
        if (!info) {
          console.info('[trust updater] startup check: up-to-date')
          return
        }
        console.info('[trust updater] startup check: update available', {
          version: info.version,
          currentVersion: info.currentVersion,
        })
        if (privacy.autoUpdateApply === 'auto') {
          console.info('[trust updater] auto-apply branch at startup')
          return invoke<void>('trust_apply_update').catch((e) => {
            console.info('[trust updater] auto-apply failed', { error: String(e) })
          })
        }
      })
      .catch((e) => {
        console.info('[trust updater] startup check failed', { error: String(e) })
      })
  }, [glyphSettings])

  // Persist whenever settings change after the initial load. Side effects
  // CANNOT live inside the setGlyphSettings updater because React StrictMode
  // double-invokes pure updaters in dev - two concurrent invoke() calls then
  // race on the same on-disk file. Doing the save here in a regular effect
  // fires exactly once per state change.
  useEffect(() => {
    if (!settingsLoadedRef.current) return
    invoke('save_glyph_settings', { json: JSON.stringify(glyphSettings) }).catch(
      (e) => console.error('save_glyph_settings failed:', e)
    )
  }, [glyphSettings])

  // PR2: hydrate user themes on mount. Each .json file in
  // app_local_data_dir/themes/ becomes a ThemeMeta in userThemes, available
  // in the picker grid + /theme QuickPicker alongside the bundled catalog.
  // Per-theme parse failures are logged + skipped (rule 14: namespaced),
  // not fatal - one bad file doesn't lock the user out of their others.
  // If the active themeId happens to be a user theme, applyTheme re-fires
  // here so the rendered output picks up the now-loaded palette (the
  // earlier settings-load applyTheme ran before userThemes was populated
  // and would have fallen through to FALLBACK_THEME_ID).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const slugs = await invoke<string[]>('glyph_list_user_themes')
        if (cancelled) return
        console.info('[glyph themes] hydrate start', { count: slugs.length })
        const loaded: ThemeMeta[] = []
        for (const slug of slugs) {
          try {
            const raw = await invoke<string>('glyph_load_user_theme', { slug })
            const parsed = parseUserTheme(raw)
            if (parsed.ok) {
              loaded.push(parsed.theme)
            } else {
              console.warn('[glyph themes] reject user theme', {
                slug,
                reason: parsed.reason,
              })
            }
          } catch (e) {
            console.warn('[glyph themes] load failed', { slug, error: e })
          }
        }
        if (cancelled) return
        setUserThemes(loaded)
        console.info('[glyph themes] hydrated', {
          loaded: loaded.length,
          skipped: slugs.length - loaded.length,
        })
        // Re-apply the theme if the active id is in the freshly-loaded
        // user catalog. settingsLoadedRef gates the first re-apply so
        // we don't fight the initial settings-load applyTheme.
        if (settingsLoadedRef.current && loaded.some((t) => t.id === glyphSettings.themeId)) {
          console.info('[glyph themes] re-apply with user catalog', {
            themeId: glyphSettings.themeId,
          })
          applyTheme(
            glyphSettings.themeId,
            glyphSettings.themeAutoPair,
            glyphSettings.themeLightnessOffset,
            glyphSettings.appearance?.accentColor,
            loaded
          )
        }
      } catch (e) {
        console.error('[glyph themes] hydrate failed:', e)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // PR2: save a user theme to disk. Mirrors the validation gauntlet in
  // parseUserTheme (the editor's onSave passes us a fully-built ThemeMeta;
  // we serialize + invoke the Rust command + update local state).
  // Returns a promise the editor awaits so the modal can stay open while
  // we persist and surface failures inline.
  const saveUserTheme = useCallback(
    async (theme: ThemeMeta): Promise<{ ok: true } | { ok: false; reason: string }> => {
      try {
        const json = serializeUserTheme(theme)
        // Round-trip the JSON through the parser as a sanity check before
        // touching disk - catches anything the editor missed that would
        // make the saved file un-loadable on next launch.
        const parsed = parseUserTheme(json)
        if (!parsed.ok) {
          console.warn('[glyph themes] save aborted (parse round-trip failed)', {
            id: theme.id,
            reason: parsed.reason,
          })
          return { ok: false, reason: parsed.reason }
        }
        await invoke('glyph_save_user_theme', { slug: theme.id, json })
        setUserThemes((prev) => {
          const filtered = prev.filter((t) => t.id !== theme.id)
          return [...filtered, parsed.theme].sort((a, b) => a.id.localeCompare(b.id))
        })
        console.info('[glyph themes] saved', { id: theme.id })
        return { ok: true }
      } catch (e) {
        console.error('[glyph themes] save failed', e)
        return { ok: false, reason: String(e) }
      }
    },
    []
  )

  // Forward-ref to updateGlyphSettings (declared later). Same pattern as
  // fireSendRef / handleNewSessionRef - avoids the TDZ that direct
  // closure capture would hit inside deleteUserTheme below.
  const updateGlyphSettingsRef = useRef<((patch: Partial<GlyphSettings>) => void) | null>(null)

  // PR2: delete a user theme. If the active themeId IS the one being
  // deleted, fall back to the default before removing - otherwise the
  // running app would render with a missing palette for one frame.
  const deleteUserTheme = useCallback(
    async (slug: string): Promise<void> => {
      try {
        if (glyphSettings.themeId === slug) {
          console.info('[glyph themes] active theme deleted, falling back', {
            from: slug,
            to: FALLBACK_THEME_ID,
          })
          updateGlyphSettingsRef.current?.({
            themeId: FALLBACK_THEME_ID,
            themeAutoPair: { ...DEFAULT_THEME_AUTO_PAIR },
          })
        }
        await invoke('glyph_delete_user_theme', { slug })
        setUserThemes((prev) => prev.filter((t) => t.id !== slug))
        console.info('[glyph themes] deleted', { slug })
      } catch (e) {
        console.error('[glyph themes] delete failed', e)
      }
    },
    [glyphSettings.themeId]
  )

  // PR-polish: import a theme JSON file by URL (HTTPS only). Sibling
  // to importUserTheme below - same validation + save pipeline, just
  // with a fetch step in front instead of a file dialog. Security
  // gauntlet (rule 13):
  //   1. URL parse + https:// check (rejects http://, file://,
  //      javascript:, data: and every other scheme)
  //   2. fetch with Accept: application/json + cache:'no-store'
  //   3. Content-Length cap (16 KiB) before reading body if the
  //      server provides it
  //   4. Length cap on the read body (some servers don't send
  //      Content-Length)
  //   5. parseUserTheme - same schema gate as file import
  //   6. saveUserTheme - round-trip + Rust persistence
  // Failures throw and the caller's onClick handler surfaces them
  // via alert() (matches the existing import-from-file UX).
  const importUserThemeFromUrl = useCallback(
    async (rawUrl: string): Promise<void> => {
      let parsed: URL
      try {
        parsed = new URL(rawUrl.trim())
      } catch {
        throw new Error('Invalid URL')
      }
      if (parsed.protocol !== 'https:') {
        throw new Error(
          'Only https:// URLs are allowed. http://, file://, javascript:, data:, and other schemes are blocked.'
        )
      }
      console.info('[glyph themes] fetch theme URL', {
        host: parsed.host,
        path: parsed.pathname,
      })
      // QA finding (high): no timeout meant slow or hanging URLs left
      // the user staring at silence. AbortSignal.timeout(10s) caps the
      // pause; the throw surfaces as the "Import from URL failed: …"
      // alert path. 10s is generous enough for slow Github CDN edges
      // and short enough that a hung URL gets a clear failure.
      const response = await fetch(parsed.toString(), {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`)
      }
      const contentLengthHeader = response.headers.get('content-length')
      if (contentLengthHeader) {
        const declared = parseInt(contentLengthHeader, 10)
        if (Number.isFinite(declared) && declared > 16 * 1024) {
          throw new Error(
            `Theme file exceeds 16 KiB cap (server declared ${declared} bytes)`
          )
        }
      }
      const text = await response.text()
      if (text.length > 16 * 1024) {
        throw new Error(
          `Theme file exceeds 16 KiB cap (${text.length} bytes after read)`
        )
      }
      const parsedTheme = parseUserTheme(text)
      if (!parsedTheme.ok) {
        throw new Error(parsedTheme.reason)
      }
      const saveResult = await saveUserTheme(parsedTheme.theme)
      if (!saveResult.ok) {
        throw new Error(saveResult.reason)
      }
      updateGlyphSettingsRef.current?.({
        themeId: parsedTheme.theme.id,
        themeAutoPair: undefined,
      })
      console.info('[glyph themes] imported from URL', {
        url: parsed.toString(),
        slug: parsedTheme.theme.id,
      })
    },
    [saveUserTheme]
  )

  // PR-polish: glyph:// custom URL handler. Registers a listener on
  // mount for OS-routed deep-link URLs (single-instance + plugin-deep-link
  // do the OS plumbing on the Rust side). Handles glyph://theme/install
  // ?url=… by:
  //   1. Parsing the URL with the WHATWG URL parser
  //   2. Confirming protocol is glyph: + action is theme/install
  //   3. Extracting the ?url= query param
  //   4. Showing a NATIVE CONFIRMATION DIALOG with the full target URL
  //      so drive-by clicks on glyph:// links in blog posts / Discord
  //      can't auto-fetch (rule 13 - explicit user consent required
  //      for any network read driven by an external URL)
  //   5. On confirm, piping through the existing importUserThemeFromUrl
  //      pipeline which already enforces HTTPS-only + 16 KiB cap +
  //      parseUserTheme + save
  //
  // The handler is set up once at mount and stays for the app lifetime.
  // The plugin's unlisten function is captured so a StrictMode double-
  // invoke doesn't leak listeners.
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    ;(async () => {
      try {
        const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link')
        const unsub = await onOpenUrl((urls) => {
          if (cancelled) return
          for (const url of urls) {
            console.info('[glyph themes] deep-link received', { url })
            let parsed: URL
            try {
              parsed = new URL(url)
            } catch {
              console.warn('[glyph themes] deep-link malformed', { url })
              continue
            }
            if (parsed.protocol !== 'glyph:') {
              console.warn('[glyph themes] deep-link wrong protocol', {
                protocol: parsed.protocol,
              })
              continue
            }
            // glyph://theme/install -> host = 'theme', pathname = '/install'
            if (parsed.host !== 'theme' || parsed.pathname !== '/install') {
              console.warn('[glyph themes] deep-link unknown action', {
                host: parsed.host,
                pathname: parsed.pathname,
              })
              continue
            }
            const fetchUrl = parsed.searchParams.get('url')
            if (!fetchUrl) {
              console.warn('[glyph themes] deep-link missing url param', { url })
              alert(
                'Glyph theme install link is missing the ?url= parameter.'
              )
              continue
            }
            // QA finding (medium): validate the ?url= target IS HTTPS
            // before showing the confirm modal. Without this, a
            // glyph://theme/install?url=javascript:alert(1) link
            // surfaces the confirm modal with "Full URL:
            // javascript:alert(1)" and an empty origin - confusing UI
            // even though the downstream importUserThemeFromUrl would
            // block the network read. Better to reject at the boundary.
            let validatedFetchUrl: URL
            try {
              validatedFetchUrl = new URL(fetchUrl)
            } catch {
              console.warn('[glyph themes] deep-link target is not a URL', {
                fetchUrl,
              })
              alert(
                `Glyph theme install link's ?url= isn't a valid URL: ${fetchUrl}`
              )
              continue
            }
            if (validatedFetchUrl.protocol !== 'https:') {
              console.warn('[glyph themes] deep-link target is not https://', {
                fetchUrl,
                protocol: validatedFetchUrl.protocol,
              })
              alert(
                `Glyph only installs themes from https:// URLs. Got: ${validatedFetchUrl.protocol}`
              )
              continue
            }
            // Explicit user consent gate (rule 13). Setting state
            // pops the ThemeInstallConfirm modal which shows the origin
            // domain in large text, the full URL in monospace, the
            // triggering glyph:// URL as the "source", and an explicit
            // Install button. Esc / Enter / backdrop click all cancel;
            // Install requires an explicit click. Replaces the native
            // window.confirm() that the first cut used - jarring visual
            // surface + less context.
            console.info('[glyph themes] deep-link prompting user', {
              fetchUrl,
              triggerUrl: url,
            })
            setPendingThemeInstall({ fetchUrl, triggerUrl: url })
          }
        })
        if (cancelled) {
          // Mount was cancelled before we got the unsubscribe handle;
          // unsubscribe immediately to avoid a leaked listener.
          unsub()
        } else {
          unlisten = unsub
          console.info('[glyph themes] deep-link listener registered')
        }
      } catch (e) {
        // Deep-link plugin not available (older Tauri build, dev env
        // without registration, etc.). Logged but not fatal - the
        // Import from URL... button is still available as the manual
        // path so the user can still install themes.
        console.warn('[glyph themes] deep-link init failed', e)
      }
    })()
    return () => {
      cancelled = true
      if (unlisten) unlisten()
    }
    // importUserThemeFromUrl is stable via useCallback - intentionally
    // not in the dep array so the listener doesn't re-register on every
    // theme save.
     
  }, [])

  // PR3: import a theme JSON file from arbitrary disk via the Tauri open
  // dialog. Two-step pipeline:
  //   1. open dialog -> Rust reads (with 16 KiB cap) -> raw JSON string
  //   2. parseUserTheme validates schema + slot allowlist + per-value
  //      deny regex; on success the parsed ThemeMeta saves through the
  //      existing user-theme save flow so the new theme appears in the
  //      picker grid immediately and survives restart.
  // The whole flow logs at every step (rule 14) so a transcript shows
  // exactly which file was picked, whether it parsed, and which slot
  // failed if it didn't.
  const importUserTheme = useCallback(async (): Promise<void> => {
    try {
      const picked = await open({
        title: 'Import theme',
        filters: [{ name: 'Glyph theme', extensions: ['json'] }],
        multiple: false,
      })
      // open() returns string | string[] | null depending on the multiple
      // flag. With multiple:false it's string | null; coerce defensively
      // because the type union is wider in the declaration.
      const path = typeof picked === 'string' ? picked : null
      if (!path) {
        console.info('[glyph themes] import cancelled by user')
        return
      }
      console.info('[glyph themes] import path picked', { path })
      const raw = await invoke<string>('glyph_import_user_theme', { path })
      const parsed = parseUserTheme(raw)
      if (!parsed.ok) {
        console.warn('[glyph themes] import rejected', { path, reason: parsed.reason })
        alert(`Couldn't import theme: ${parsed.reason}`)
        return
      }
      // Save via the existing user-theme save flow so the file lands in
      // app_local_data_dir/themes/<slug>.json and userThemes state picks
      // it up. The original picked path stays untouched.
      const result = await saveUserTheme(parsed.theme)
      if (!result.ok) {
        console.warn('[glyph themes] import save failed', {
          slug: parsed.theme.id,
          reason: result.reason,
        })
        alert(`Couldn't save imported theme: ${result.reason}`)
        return
      }
      console.info('[glyph themes] imported and saved', {
        path,
        slug: parsed.theme.id,
      })
      // Switch to the imported theme so the user immediately sees what
      // they just brought in. Matches the post-save behavior in the
      // editor's onSave handler.
      updateGlyphSettingsRef.current?.({
        themeId: parsed.theme.id,
        themeAutoPair: undefined,
      })
    } catch (e) {
      console.error('[glyph themes] import failed', e)
      alert(`Import failed: ${e}`)
    }
  }, [saveUserTheme])

  // Reflect OS color-scheme changes when themeAutoPair is set. Re-applies
  // the theme through the full pipeline so the new sibling's palette
  // (different from `.dark` flipping alone) lands in one frame. No-op
  // when themeAutoPair is undefined - the user picked a specific theme
  // and OS pref is irrelevant.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    if (!glyphSettings.themeAutoPair) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      applyTheme(
        glyphSettings.themeId,
        glyphSettings.themeAutoPair,
        glyphSettings.themeLightnessOffset,
        glyphSettings.appearance?.accentColor,
        userThemes
      )
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [
    glyphSettings.themeId,
    glyphSettings.themeAutoPair,
    glyphSettings.themeLightnessOffset,
    glyphSettings.appearance?.accentColor,
    userThemes,
  ])

  // Mirror the resolved theme's appearance into local state so the header
  // toggle's icon re-renders both when the user changes themeId AND when
  // the OS pref flips while themeAutoPair is set. Kept separate from the
  // effect above so the DOM application (applyTheme) and the React state
  // mirror stay decoupled.
  useEffect(() => {
    const update = () => {
      const resolvedId = resolveThemeId(
        glyphSettings.themeId,
        glyphSettings.themeAutoPair
      )
      const next: 'light' | 'dark' =
        findThemeInCatalog(resolvedId, userThemes)?.appearance ?? 'light'
      setResolvedTheme((prev) => {
        if (prev !== next) {
          console.info('[glyph theme] resolved changed', {
            themeId: glyphSettings.themeId,
            autoPair: glyphSettings.themeAutoPair,
            resolvedId,
            appearance: next,
          })
        }
        return next
      })
    }
    update()
    if (
      glyphSettings.themeAutoPair &&
      typeof window !== 'undefined' &&
      window.matchMedia
    ) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
  }, [glyphSettings.themeId, glyphSettings.themeAutoPair, userThemes])

  // Merge a partial patch into the current settings. Pure: persistence is
  // handled by the effect above that watches glyphSettings. applyTheme,
  // applyAppearance, applyTypography, applyLayout are idempotent DOM ops
  // so they're safe even when StrictMode double-invokes the updater
  // (set class / set CSS var).
  const updateGlyphSettings = useCallback(
    (patch: Partial<GlyphSettings>) => {
      setGlyphSettings((prev) => {
        const next = { ...prev, ...patch }
        // Theme application fires when any of the four theme axes changes:
        // themeId, themeAutoPair, themeLightnessOffset, or the accent
        // override (lives under appearance.accentColor). Uses `in` checks
        // rather than `!== undefined` so callers can explicitly clear
        // themeAutoPair by passing { themeAutoPair: undefined }.
        const themeChanged =
          ('themeId' in patch && patch.themeId !== prev.themeId) ||
          ('themeAutoPair' in patch &&
            JSON.stringify(patch.themeAutoPair) !==
              JSON.stringify(prev.themeAutoPair)) ||
          ('themeLightnessOffset' in patch &&
            patch.themeLightnessOffset !== prev.themeLightnessOffset) ||
          (patch.appearance?.accentColor !== undefined &&
            patch.appearance.accentColor !== prev.appearance?.accentColor)
        if (themeChanged) {
          applyTheme(
            next.themeId,
            next.themeAutoPair,
            next.themeLightnessOffset,
            next.appearance?.accentColor,
            userThemes
          )
        }
        // Each nested section is deep-merged so a caller can pass a
        // partial group (e.g. `{ typography: { chatFontSize: 17 } }`)
        // without wiping the other keys in that group. Then the
        // corresponding apply function patches the runtime DOM.
        if (patch.appearance) {
          next.appearance = { ...prev.appearance, ...patch.appearance }
          applyAppearance(next.appearance)
        }
        if (patch.typography) {
          next.typography = { ...prev.typography, ...patch.typography } as TypographySettings
          applyTypography(next.typography)
        }
        if (patch.layout) {
          next.layout = { ...prev.layout, ...patch.layout } as LayoutSettings
          applyLayout(next.layout)
        }
        if (patch.composer) {
          next.composer = { ...prev.composer, ...patch.composer } as ComposerSettings
          // No DOM side-effect for composer - its keydown handler reads
          // glyphSettings.composer.submitOnEnter directly each render.
        }
        if (patch.defaults) {
          next.defaults = {
            ...prev.defaults,
            ...patch.defaults,
          } as SessionDefaultsSettings
          // No DOM side-effect - applied at session-create time by
          // handleNewSession reading glyphSettings.defaults.
        }
        if (patch.codeViewer) {
          next.codeViewer = {
            ...prev.codeViewer,
            ...patch.codeViewer,
          } as CodeViewerSettings
          // No DOM side-effect - FileViewerModal reads
          // glyphSettings.codeViewer directly each render.
        }
        if (patch.window) {
          next.window = { ...prev.window, ...patch.window } as WindowSettings
          applyWindow(next.window)
          // Surface the rememberWindowState transition in transcripts.
          // Honest about the deferred effect because the plugin's
          // denylist is read at register time (next launch).
          if (
            patch.window.rememberWindowState !== undefined &&
            patch.window.rememberWindowState !== prev.window?.rememberWindowState
          ) {
            console.info('[glyph settings] rememberWindowState changed', {
              value: patch.window.rememberWindowState,
              note: 'takes effect on next launch',
            })
          }
        }
        if (patch.keybindings) {
          // PR-3.5: merge sparse override maps. Passing
          // `{ keybindings: { newSession: 'Ctrl+Alt+N' } }` updates
          // just that one entry without erasing other overrides.
          // Passing an empty entry deletes the override for that key
          // (caller convention: `{ keybindings: { newSession: undefined } }`).
          next.keybindings = {
            ...(prev.keybindings ?? {}),
            ...patch.keybindings,
          }
          // No DOM side-effect - the chord lookup in the central
          // keydown handler reads glyphSettings.keybindings each render.
        }
        if (patch.language && patch.language !== prev.language) {
          // Side-effect: flip i18next active language + <html lang>/<dir>.
          // The actual UI re-renders via useTranslation() subscribers
          // listening for 'languageChanged'.
          applyLanguage(next.language)
        }
        return next
      })
    },
    // userThemes is read by the themeChanged branch above so applyTheme
    // can resolve user theme ids through the unified catalog. Deps array
    // must include it or React's exhaustive-deps lint flags + a new
    // user theme wouldn't render correctly on first pick after creation.
    [userThemes]
  )

  // Wire the forward-ref so deleteUserTheme (declared above) can call
  // through to the current updateGlyphSettings closure.
  useEffect(() => {
    updateGlyphSettingsRef.current = updateGlyphSettings
  })

  // Apply a named preset by merging its multi-section patch through
  // updateGlyphSettings. Logged with the preset id for traceability so
  // a console transcript shows what the user clicked.
  const applyPreset = useCallback(
    (preset: GlyphPreset) => {
      console.info('[glyph settings] preset applied', {
        presetId: preset.id,
        changedKeys: Object.keys(preset.patch),
      })
      updateGlyphSettings(preset.patch)
    },
    [updateGlyphSettings]
  )
  const [hasLoaded, setHasLoaded] = useState(false)
  // Sidebar state. Default closed - the user reveals it via the edge toggle.
  // Opening grows the OS window leftward by SIDEBAR_CSS_WIDTH so the main
  // chat content keeps its exact pixel width (the sidebar appears from
  // "outside" the original window). See toggleSidebar below.
  const [sidebarOpen, setSidebarOpen] = useState(false)
  // Physical pixels we shifted the window leftward on the most recent open.
  // On close we shift back by this exact amount. Tracked as a ref (not state)
  // because it's purely a "memo of what we did to the OS" - re-rendering on
  // it would be wasteful. Asymmetric on close because when the window starts
  // near the monitor's left edge we clamp leftward growth and grow rightward
  // for the remainder; closing undoes only the leftward portion so the right
  // edge returns to its pre-open position.
  const leftwardGrowthRef = useRef(0)
  // Right sidebar (session history). Mirror of the left sidebar's
  // mechanics: opening grows the OS window rightward by
  // RIGHT_SIDEBAR_INITIAL_WIDTH so the chat content keeps its exact
  // pixel width. When the window is flush against the monitor's right
  // edge the Rust side falls back to growing leftward for the
  // remainder - mirror of the left's flush-left degenerate case. See
  // toggleRightSidebar below.
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false)
  // Pixels the window shifted LEFTWARD on the most recent right-sidebar
  // open. Non-zero only in the flush-right degenerate case; on close we
  // shift back rightward by this exact amount so the window returns to
  // its pre-open bounds.
  const rightShiftRef = useRef(0)
  // Right sidebar width in CSS pixels. Default on first launch; once the
  // persisted glyphSettings.rightSidebarWidth loads we sync it once into
  // this state (effect below). Local during drag so we don't write the
  // settings file 60 times per second - pointerup commits the final
  // value back to settings.
  const [rightSidebarWidth, setRightSidebarWidth] = useState(
    RIGHT_SIDEBAR_INITIAL_WIDTH
  )
  // True while the user is actively dragging the right sidebar's resize
  // handle. Suppresses the wrapper's CSS width transition so the width
  // tracks the pointer exactly instead of easing toward each new value
  // over SIDEBAR_ANIM_MS.
  const [isResizingRight, setIsResizingRight] = useState(false)
  // Drag state for the right sidebar resize handle. setPointerCapture +
  // pointermove on a single element gives us cross-platform pointer
  // tracking without a global mousemove listener. The Escape keydown
  // handler below reads this ref to know if there's a drag to cancel.
  const rightSidebarDragRef = useRef<{
    startWidth: number
    startPointerX: number
    pointerId: number
  } | null>(null)
  // One-shot guard: when glyphSettings finishes loading from disk we
  // sync rightSidebarWidth from it once. Subsequent settings changes
  // (including our own pointerup commit) don't re-sync because the
  // local state may already be ahead - e.g., mid-drag.
  const rightSidebarWidthSyncedRef = useRef(false)
  // True when the chat scroll container is scrolled above the bottom by
  // more than a small threshold. Drives the floating "jump-to-bottom"
  // button so users in long sessions don't have to wheel-scroll back to
  // the latest message. Updated by the scroll handler on the chat
  // scroll container.
  const [isScrolledUp, setIsScrolledUp] = useState(false)
  // Per-session workspaces: cwd is no longer App-level state. It's
  // DERIVED from the active session's workspaceCwd, with a fallback
  // to globalDefaultWorkspace (the last picked workspace, persisted
  // via load_workspace/save_workspace and used as the default for
  // new tabs).
  //
  // Changing the workspace from the picker updates the ACTIVE
  // session's workspaceCwd AND the global default (so the next new
  // tab inherits it). Switching tabs makes cwd jump to whatever the
  // new active session has stamped — that's the per-session goal.
  const [globalDefaultWorkspace, setGlobalDefaultWorkspace] = useState<
    string | null
  >(null)
  // Derived workspace path. Reads sessions + activeUid directly (not
  // the `active` useMemo) because `active` is computed later in the
  // component and cwd is needed by many useCallback / useEffect
  // declarations BEFORE that. Stable across unrelated session-state
  // churn (streaming updates, message appends) because it only
  // recomputes when activeUid changes OR when the active session's
  // workspaceCwd changes.
  const activeWorkspaceCwd = useMemo(() => {
    const s = sessions.find((x) => x.uid === activeUid)
    return s?.workspaceCwd ?? undefined
  }, [sessions, activeUid])
  const cwd: string | null = activeWorkspaceCwd ?? globalDefaultWorkspace
  // Mirror globalDefaultWorkspace into the module slot newSession reads
  // so freshly-opened tabs carry the user's most recent workspace pick
  // by default. Without this, new sessions would always start with
  // workspaceCwd=null and only adopt the global at the cwd-fallback
  // level — which would silently shift if the user later picked a
  // different default.
  useEffect(() => {
    __defaultWorkspaceForNewSession = globalDefaultWorkspace
  }, [globalDefaultWorkspace])
  const [sidebarEntries, setSidebarEntries] = useState<FsEntry[] | null>(null)
  // Workspace picker (status bar) context menu + inline-rename state.
  // Workspace pill context menu is now a NATIVE OS popup - built and
  // shown imperatively in the StatusBar's onWorkspaceContextMenu prop
  // callback (search for `glyph workspace context menu`). No HTML state
  // needed for it here.
  const [workspaceRenaming, setWorkspaceRenaming] = useState(false)
  // Pending text the sidebar wants to insert into the composer's textarea.
  const [pendingInsert, setPendingInsert] = useState<string | null>(null)
  // Whole-draft replacement for the active Composer. Set when the user
  // picks a history entry from the Ctrl+R modal; cleared by Composer's
  // onReplaceHandled. Decoupled from pendingInsert so a sidebar drag and
  // a history pick don't fight for the same slot.
  const [pendingReplace, setPendingReplace] = useState<string | null>(null)
  // Attachments produced by OS-level drag-drop, queued for the Composer to pick
  // up. Each entry already has the path copied into our attachments dir and a
  // preview URL (for images/videos).
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[] | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const sessionCounter = useRef(1)

  // Bumped on every fs op so expanded FolderNodes re-fetch their children.
  const [refreshNonce, setRefreshNonce] = useState(0)

  // Refresh the sidebar for the currently-selected workspace. Pure list-refresh
  // - never overwrites `cwd`, so picking a workspace can't be clobbered by a
  // later refresh. Bumps the nonce so expanded subtrees refetch.
  const refreshSidebar = useCallback(async () => {
    if (!cwd) return
    try {
      const list = await invoke<FsEntry[]>('list_directory', { path: cwd })
      setSidebarEntries(list)
      setRefreshNonce((n) => n + 1)
    } catch (e) {
      console.error('sidebar refresh failed:', e)
      setSidebarEntries([])
    }
  }, [cwd])

  // Toggle the sidebar AND resize the OS window in lockstep so the chat
  // content keeps its exact pixel position throughout the transition (no
  // re-centering "jump"). Open → grow leftward by the sidebar's width;
  // close → shrink back. When the window is too close to the monitor's
  // left edge we clamp the leftward shift and grow rightward for the rest;
  // leftwardGrowthRef remembers how much actually went leftward so we can
  // undo it precisely on close.
  //
  // Why the chat doesn't move: the content area's width equals
  // (window_outer_width - sidebar_width - toggle). The Rust task animates
  // window_outer_width upward at the same rate (and using the same easing
  // curve) as the CSS transition on the sidebar's width - so the
  // difference stays constant. With a constant content area width, the
  // `mx-auto max-w-3xl` chat is centered at the same screen x every frame.
  //
  // Two animations, one curve:
  //   - CSS: `transition: width 200ms cubic-bezier(0.33, 1, 0.68, 1)` on
  //     the sidebar wrapper (see the JSX).
  //   - Rust: a tokio task driving `SetWindowPos` at ~60Hz with
  //     `ease_out_cubic`, which IS that bezier in closed form.
  //
  // Timing: the IPC dispatch is deferred to useLayoutEffect (below) so it
  // fires AFTER React has committed the new sidebar state. Without that,
  // on Glyph's large App tree the IPC can reach Rust before React commits
  // - Rust then starts animating the window while the sidebar is still at
  // width 0, content area is briefly wider than it should be, and the
  // chat re-centers leftward for one frame. That mismatched paint is the
  // "momentary white vertical line on the right" - it's just extra chat
  // right-margin briefly exposed.
  //
  // Rapid toggling is safe - the Rust command bumps a generation counter
  // on every invocation and any in-flight task aborts when superseded.
  const pendingSidebarToggleRef = useRef<{ opening: boolean } | null>(null)
  const toggleSidebar = useCallback(() => {
    const opening = !sidebarOpen
    console.info('[glyph sidebar] toggle start', { opening })
    pendingSidebarToggleRef.current = { opening }
    setSidebarOpen(opening)
  }, [sidebarOpen])

  // Dispatch the OS-resize IPC AFTER React commits the new sidebar width
  // and CSS sets up its transition. useLayoutEffect runs synchronously
  // post-commit, pre-paint - so by the time Rust receives the IPC, CSS
  // is guaranteed to have started (or be about to start) its animation.
  // This eliminates the race where Rust would resize the window before
  // the sidebar's CSS width changed, exposing extra white margin on the
  // chat's right side.
  useLayoutEffect(() => {
    const pending = pendingSidebarToggleRef.current
    if (!pending) return
    pendingSidebarToggleRef.current = null
    const { opening } = pending
    // QA fix: re-push the active theme's bg-0 to WebView2 +
    // hbrBackground BEFORE the resize animation starts so the
    // newly-exposed area paints with the current theme color
    // (not WebView2's stale white default). Without this the
    // user sees a one-frame white flash at the edge during grow.
    ;(async () => {
      await refreshWindowBgForActiveTheme()
      try {
        const appliedLeftGrowth = await invoke<number>(
          'glyph_animate_sidebar_resize',
          {
            side: 'left',
            opening,
            sidebarCssWidth: SIDEBAR_CSS_WIDTH,
            leftwardGrowthToUndo: leftwardGrowthRef.current,
            durationMs: SIDEBAR_ANIM_MS,
          }
        )
        leftwardGrowthRef.current = opening ? appliedLeftGrowth : 0
        console.info('[glyph sidebar] toggle done', { opening, appliedLeftGrowth })
      } catch (e) {
        console.error('[glyph sidebar] resize failed:', e)
        leftwardGrowthRef.current = 0
      }
    })()
  }, [sidebarOpen])

  // Right-sidebar toggle. Mirror of toggleSidebar above. The React state
  // flip happens immediately so commit-then-paint stays consistent; the
  // useLayoutEffect below dispatches the OS-resize IPC AFTER commit so
  // CSS has started its transition before Rust starts moving the window.
  const pendingRightSidebarToggleRef = useRef<{ opening: boolean } | null>(null)
  const toggleRightSidebar = useCallback(() => {
    const opening = !rightSidebarOpen
    console.info('[glyph right-sidebar] toggle start', { opening })
    pendingRightSidebarToggleRef.current = { opening }
    setRightSidebarOpen(opening)
  }, [rightSidebarOpen])

  useLayoutEffect(() => {
    const pending = pendingRightSidebarToggleRef.current
    if (!pending) return
    pendingRightSidebarToggleRef.current = null
    const { opening } = pending
    // QA fix: same as the left-sidebar effect above - re-push the
    // active theme's bg-0 to WebView2 + hbrBackground BEFORE the
    // resize animation starts. Without this, the newly-exposed
    // sliver at the right edge during sidebar grow paints with
    // WebView2's stale default (white) for one frame.
    ;(async () => {
      await refreshWindowBgForActiveTheme()
      try {
        const appliedLeftShift = await invoke<number>(
          'glyph_animate_sidebar_resize',
          {
            side: 'right',
            opening,
            sidebarCssWidth: rightSidebarWidth,
            leftwardGrowthToUndo: rightShiftRef.current,
            durationMs: SIDEBAR_ANIM_MS,
          }
        )
        rightShiftRef.current = opening ? appliedLeftShift : 0
        console.info('[glyph right-sidebar] toggle done', {
          opening,
          appliedLeftShift,
        })
      } catch (e) {
        console.error('[glyph right-sidebar] resize failed:', e)
        rightShiftRef.current = 0
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- justified: rightSidebarWidth is the live width; adding it would re-fire the animation on every drag pixel. The animation is keyed on the open/close transition only.
  }, [rightSidebarOpen])

  // One-shot sync of the persisted right-sidebar width into local state
  // after glyphSettings finishes loading from disk. Subsequent settings
  // changes (theme, statusBar, even our own rightSidebarWidth commit)
  // don't re-sync - once synced, the local state is authoritative.
  useEffect(() => {
    if (rightSidebarWidthSyncedRef.current) return
    if (!hasLoaded) return
    rightSidebarWidthSyncedRef.current = true
    const persisted = glyphSettings.rightSidebarWidth
    if (typeof persisted === 'number') {
      const clamped = Math.max(
        RIGHT_SIDEBAR_MIN_WIDTH,
        Math.min(RIGHT_SIDEBAR_MAX_WIDTH, persisted)
      )
      if (clamped !== rightSidebarWidth) {
        console.info('[glyph right-sidebar resize] sync from settings', {
          persisted,
          clamped,
        })
        // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: one-shot sync of persisted sidebar width into local state once settings load; gated by `clamped !== rightSidebarWidth` so it bails when already in sync.
        setRightSidebarWidth(clamped)
      }
    }
  }, [hasLoaded, glyphSettings.rightSidebarWidth, rightSidebarWidth])

  // Drag-resize handlers for the right sidebar. The handle in
  // RightSidebar.tsx wires onPointerDown to handleRightSidebarResizeStart;
  // the same element receives onPointerMove / onPointerUp via implicit
  // pointer capture established in start. Escape (handled by the global
  // keydown listener below) cancels mid-drag and reverts to startWidth.
  const handleRightSidebarResizeStart = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      event.preventDefault()
      const startWidth = rightSidebarWidth
      const startPointerX = event.clientX
      const pointerId = event.pointerId
      rightSidebarDragRef.current = { startWidth, startPointerX, pointerId }
      try {
        ;(event.currentTarget as Element).setPointerCapture(pointerId)
      } catch (e) {
        console.warn(
          '[glyph right-sidebar resize] setPointerCapture failed',
          e
        )
      }
      setIsResizingRight(true)
      console.info('[glyph right-sidebar resize] start', {
        startWidth,
        startPointerX,
      })
    },
    [rightSidebarWidth]
  )

  const handleRightSidebarResizeMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = rightSidebarDragRef.current
      if (!drag) return
      // Handle sits at the visual LEFT edge of the right sidebar. Moving
      // the pointer LEFT (clientX decreases) grows the sidebar wider.
      const cssDelta = drag.startPointerX - event.clientX
      const target = drag.startWidth + cssDelta
      const newWidth = Math.max(
        RIGHT_SIDEBAR_MIN_WIDTH,
        Math.min(RIGHT_SIDEBAR_MAX_WIDTH, target)
      )
      if (newWidth === rightSidebarWidth) return
      const delta = newWidth - rightSidebarWidth
      invoke<number>('glyph_resize_sidebar_drag', {
        side: 'right',
        deltaCssWidth: delta,
        currentShift: rightShiftRef.current,
      })
        .then((newShift) => {
          rightShiftRef.current = newShift
        })
        .catch((e) => {
          console.error(
            '[glyph right-sidebar resize] drag IPC failed:',
            e
          )
        })
      setRightSidebarWidth(newWidth)
    },
    [rightSidebarWidth]
  )

  const handleRightSidebarResizeEnd = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const drag = rightSidebarDragRef.current
      if (!drag) return
      rightSidebarDragRef.current = null
      try {
        ;(event.currentTarget as Element).releasePointerCapture(drag.pointerId)
      } catch {
        // Pointer may already be released (pointercancel etc.) - fine.
      }
      setIsResizingRight(false)
      console.info('[glyph right-sidebar resize] done', {
        finalWidth: rightSidebarWidth,
      })
      // Commit the final width to persisted settings. We skip writes
      // during drag so save_glyph_settings doesn't fire 60 times per
      // second.
      updateGlyphSettings({ rightSidebarWidth })
    },
    [rightSidebarWidth, updateGlyphSettings]
  )

  const handleRightSidebarResizeReset = useCallback(() => {
    if (rightSidebarDragRef.current) return // mid-drag double-click - ignore
    const target = RIGHT_SIDEBAR_INITIAL_WIDTH
    if (target === rightSidebarWidth) return
    const delta = target - rightSidebarWidth
    invoke<number>('glyph_resize_sidebar_drag', {
      side: 'right',
      deltaCssWidth: delta,
      currentShift: rightShiftRef.current,
    })
      .then((newShift) => {
        rightShiftRef.current = newShift
      })
      .catch((e) => {
        console.error(
          '[glyph right-sidebar resize] reset IPC failed:',
          e
        )
      })
    console.info('[glyph right-sidebar resize] double-click reset', {
      from: rightSidebarWidth,
      to: target,
    })
    setRightSidebarWidth(target)
    updateGlyphSettings({ rightSidebarWidth: target })
  }, [rightSidebarWidth, updateGlyphSettings])

  // Escape mid-drag reverts the right sidebar to its pre-drag width.
  // Global keydown listener because the drag handle may not have focus -
  // pointer capture doesn't imply keyboard focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const drag = rightSidebarDragRef.current
      if (!drag) return
      const revertDelta = drag.startWidth - rightSidebarWidth
      if (revertDelta !== 0) {
        invoke<number>('glyph_resize_sidebar_drag', {
          side: 'right',
          deltaCssWidth: revertDelta,
          currentShift: rightShiftRef.current,
        })
          .then((newShift) => {
            rightShiftRef.current = newShift
          })
          .catch((err) => {
            console.error(
              '[glyph right-sidebar resize] cancel IPC failed:',
              err
            )
          })
        setRightSidebarWidth(drag.startWidth)
      }
      rightSidebarDragRef.current = null
      setIsResizingRight(false)
      console.info('[glyph right-sidebar resize] cancelled', {
        reason: 'escape',
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rightSidebarWidth])

  // One-shot workspace resolution: persisted choice first, fall back to the
  // process cwd. Runs once on mount.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const saved = await invoke<string | null>('load_workspace')
        if (cancelled) return
        if (saved) {
          setGlobalDefaultWorkspace(saved)
          return
        }
      } catch (e) {
        console.error('load_workspace failed:', e)
      }
      try {
        const c = await invoke<string>('get_cwd')
        if (!cancelled) setGlobalDefaultWorkspace(c)
      } catch (e) {
        console.error('get_cwd failed:', e)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Refresh sidebar whenever the active workspace changes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: refreshSidebar stages state from a Tauri RPC; effect re-fires when refreshSidebar's identity changes which is its workspace dep.
    refreshSidebar()
  }, [refreshSidebar])

  const handleChooseWorkspace = useCallback(async () => {
    try {
      const result = await openFileDialog({
        multiple: false,
        directory: true,
        title: i18n.t('chat:dialogs.pickWorkspace'),
      })
      if (typeof result === 'string' && result) {
        // Per-session: stamp the picked workspace on the ACTIVE session
        // only. Other tabs keep their own (or the fallback to the
        // global default). Also bump globalDefaultWorkspace so the next
        // new tab inherits this pick. activeUid is read directly (not
        // via the `active` useMemo, which is computed later in the
        // component) to keep this callback's declaration position.
        const targetUid = activeUid
        if (targetUid) {
          setSessions((prev) =>
            prev.map((s) =>
              s.uid === targetUid ? { ...s, workspaceCwd: result } : s,
            ),
          )
        }
        setGlobalDefaultWorkspace(result)
        try {
          await invoke('save_workspace', { path: result })
        } catch (e) {
          console.error('save_workspace failed:', e)
        }
        console.info('[glyph workspace] picker set', {
          path: result,
          targetUid,
        })
      }
    } catch (e) {
      console.error('workspace picker failed:', e)
    }
  }, [activeUid])

  const handleRevealWorkspace = useCallback(() => {
    if (!cwd) return
    invoke('reveal_in_file_manager', { path: cwd, select: false }).catch((e) =>
      window.alert(`Open in File Explorer failed: ${e}`)
    )
  }, [cwd])

  const handleWorkspaceRenameCommit = useCallback(
    async (newName: string) => {
      if (!cwd) {
        setWorkspaceRenaming(false)
        return
      }
      const sep = cwd.includes('\\') ? '\\' : '/'
      const idx = cwd.lastIndexOf(sep)
      const parent = idx >= 0 ? cwd.slice(0, idx) : ''
      const newPath = parent ? `${parent}${sep}${newName}` : newName
      if (newPath === cwd) {
        setWorkspaceRenaming(false)
        return
      }
      try {
        await invoke('rename_path', { oldPath: cwd, newPath })
        // Rename cascades to EVERY session whose workspaceCwd matches
        // the old path — renaming a folder on disk would break all
        // tabs pointing at it otherwise. Also update the global
        // default if it matches, so future new tabs use the new name.
        const oldPath = cwd
        setSessions((prev) =>
          prev.map((s) =>
            s.workspaceCwd === oldPath
              ? { ...s, workspaceCwd: newPath }
              : s,
          ),
        )
        if (globalDefaultWorkspace === oldPath) {
          setGlobalDefaultWorkspace(newPath)
        }
        try {
          await invoke('save_workspace', { path: newPath })
        } catch (e) {
          console.error('save_workspace after rename failed:', e)
        }
      } catch (e) {
        window.alert(`Rename failed: ${e}`)
      } finally {
        setWorkspaceRenaming(false)
      }
    },
    [cwd, globalDefaultWorkspace]
  )

  // workspaceCtxItems removed - workspace pill menu is now native, items
  // are built inline inside the StatusBar's onWorkspaceContextMenu cb.

  // OS-level drag-drop via HTML5 (we disabled Tauri's window-level interception
  // so that internal sidebar drags work). For OS file drops we get File
  // objects via dataTransfer.files; we read bytes and save them into the
  // attachments dir, then build Attachment chips with thumbnails for media.
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      // Block default navigation behaviour when dragging files over the window.
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
      }
    }
    const onDrop = async (e: DragEvent) => {
      // Only intercept drops that include OS files. Internal HTML5 drags from
      // the sidebar don't include Files in dataTransfer, so they pass through.
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) {
        return
      }
      e.preventDefault()
      const files = Array.from(e.dataTransfer.files ?? [])
      if (files.length === 0) return
      const built: Attachment[] = []
      for (const file of files) {
        try {
          const buf = await file.arrayBuffer()
          const data = Array.from(new Uint8Array(buf))
          const savedPath = await invoke<string>('save_dropped_file', {
            name: file.name,
            data,
          })
          const kind = detectFileKind(file.name)
          const previewUrl =
            kind === 'file' ? undefined : convertFileSrc(savedPath)
          built.push({
            uid: crypto.randomUUID(),
            path: savedPath,
            name: file.name,
            kind,
            previewUrl,
          })
        } catch (err) {
          console.error('save_dropped_file failed for', file.name, err)
        }
      }
      if (built.length > 0) setPendingAttachments(built)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Single-click opens the viewer; double-click inserts @path into the prompt.
  // The viewer can be opened in initial edit mode (Edit context menu action).
  const [viewerState, setViewerState] = useState<{ path: string; edit?: boolean } | null>(null)
  const handleSidebarFileClick = useCallback(
    (path: string, action: 'insert' | 'open') => {
      if (action === 'insert') setPendingInsert(`@${path}`)
      else setViewerState({ path })
    },
    []
  )

  // (Legacy ctxMenu state removed - the file-tree context menu is now a
  // native OS popup built imperatively in showFileTreeContextMenu, which
  // owns its lifecycle through Tauri's Menu API.)
  // Path of the entry currently being renamed inline. null = no rename in flight.
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  // Internal "clipboard" for copy/paste. Holds multiple paths so the user can
  // copy/cut a multi-selection.
  const [fsClipboard, setFsClipboard] = useState<{
    paths: string[]
    mode: 'copy' | 'cut'
  } | null>(null)
  // Multi-select state. Tracks the set of currently-selected paths plus the
  // anchor for Shift+Click range selection. Flat order list for the visible
  // tree is derived in handleSelect from sidebarEntries (top level only for
  // v0.1 - Shift+Click within deep folders may not range-select cleanly).
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const lastSelectedRef = useRef<string | null>(null)

  // Undo/redo stacks for filesystem ops. Each FsAction has enough info to
  // perform itself (redo) and to invert itself (undo). Declared BEFORE any
  // file-op callback so they can reference pushAction in their deps array.
  type FsAction =
    | { kind: 'rename'; from: string; to: string }
    | { kind: 'create'; path: string }
    | { kind: 'delete'; originalPath: string; trashPath: string }
  const [undoStack, setUndoStack] = useState<FsAction[]>([])
  const [redoStack, setRedoStack] = useState<FsAction[]>([])

  const pushAction = useCallback((action: FsAction) => {
    setUndoStack((prev) => [...prev, action])
    setRedoStack([])
  }, [])

  // Apply an FsAction forward (used by redo).
  const applyAction = useCallback(async (action: FsAction): Promise<boolean> => {
    try {
      if (action.kind === 'rename') {
        await invoke('rename_path', { oldPath: action.from, newPath: action.to })
      } else if (action.kind === 'create') {
        await invoke('create_file', { path: action.path })
      } else if (action.kind === 'delete') {
        await invoke('rename_path', {
          oldPath: action.originalPath,
          newPath: action.trashPath,
        })
      }
      return true
    } catch (e) {
      window.alert(`Action failed: ${e}`)
      return false
    }
  }, [])

  // Invert an FsAction (used by undo).
  const invertAction = useCallback(async (action: FsAction): Promise<boolean> => {
    try {
      if (action.kind === 'rename') {
        await invoke('rename_path', { oldPath: action.to, newPath: action.from })
      } else if (action.kind === 'create') {
        await invoke('delete_path', { path: action.path })
      } else if (action.kind === 'delete') {
        await invoke('rename_path', {
          oldPath: action.trashPath,
          newPath: action.originalPath,
        })
      }
      return true
    } catch (e) {
      window.alert(`Undo failed: ${e}`)
      return false
    }
  }, [])

  const handleUndo = useCallback(async () => {
    if (undoStack.length === 0) return
    const last = undoStack[undoStack.length - 1]
    const ok = await invertAction(last)
    if (!ok) return
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [...prev, last])
    await refreshSidebar()
  }, [undoStack, invertAction, refreshSidebar])

  const handleRedo = useCallback(async () => {
    if (redoStack.length === 0) return
    const last = redoStack[redoStack.length - 1]
    const ok = await applyAction(last)
    if (!ok) return
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [...prev, last])
    await refreshSidebar()
  }, [redoStack, applyAction, refreshSidebar])

  // True when the event's target is an editing surface - the composer textarea,
  // the inline rename input, the file viewer's CodeMirror (contenteditable), or
  // any other text input. We must NOT hijack Ctrl+Z/Y in these contexts: the
  // editor's own native undo handles them.
  const isEditingSurface = (e: KeyboardEvent): boolean => {
    const t = e.target as HTMLElement | null
    if (!t) return false
    if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') return true
    if (t.isContentEditable) return true
    // CodeMirror v6 renders into a div.cm-editor with focusable cm-content.
    if (t.closest('.cm-editor, .cm-content, [contenteditable="true"]')) return true
    return false
  }

  // Global keyboard shortcuts for file-explorer undo/redo. Skipped entirely
  // when the user is typing in the composer or a file editor - those have
  // their own native undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditingSurface(e)) return
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        handleUndo()
      } else if (
        (e.ctrlKey || e.metaKey) &&
        ((e.shiftKey && e.key.toLowerCase() === 'z') || e.key.toLowerCase() === 'y')
      ) {
        e.preventDefault()
        handleRedo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleUndo, handleRedo])

  // Move a set of source paths into a destination folder, one by one. Used by
  // drag-and-drop. Auto-renames on collision so the move never fails when a
  // file with the same name already exists in the target.
  const moveIntoFolder = useCallback(
    async (sourcePaths: string[], folderPath: string) => {
      for (const sourcePath of sourcePaths) {
        if (
          folderPath === sourcePath ||
          folderPath.startsWith(sourcePath + '\\') ||
          folderPath.startsWith(sourcePath + '/')
        ) {
          continue
        }
        const srcSep = sourcePath.includes('\\') ? '\\' : '/'
        const fileName = sourcePath.slice(sourcePath.lastIndexOf(srcSep) + 1)
        const dstSep = folderPath.includes('\\') ? '\\' : '/'
        const desired = `${folderPath}${dstSep}${fileName}`
        if (desired === sourcePath) continue
        try {
          const newPath = await invoke<string>('unique_destination', { path: desired })
          await invoke('rename_path', { oldPath: sourcePath, newPath })
          pushAction({ kind: 'rename', from: sourcePath, to: newPath })
        } catch (e) {
          window.alert(`Move "${fileName}" failed: ${e}`)
        }
      }
      await refreshSidebar()
    },
    [refreshSidebar, pushAction]
  )

  // Inline-friendly: create a placeholder file with an auto-unique name, then
  // immediately drop into inline rename so the user types the real name. No
  // native prompt dialog.
  const handleNewFile = useCallback(async () => {
    if (!cwd) return
    const sep = cwd.includes('\\') ? '\\' : '/'
    const desired = `${cwd}${sep}new file.txt`
    try {
      const finalPath = await invoke<string>('unique_destination', {
        path: desired,
      })
      await invoke('create_file', { path: finalPath })
      pushAction({ kind: 'create', path: finalPath })
      await refreshSidebar()
      setRenamingPath(finalPath)
    } catch (e) {
      window.alert(`Failed to create file: ${e}`)
    }
  }, [cwd, refreshSidebar, pushAction])

  const handleNewFolder = useCallback(async () => {
    if (!cwd) return
    const sep = cwd.includes('\\') ? '\\' : '/'
    const desired = `${cwd}${sep}new folder`
    try {
      const finalPath = await invoke<string>('unique_destination', {
        path: desired,
      })
      await invoke('create_folder', { path: finalPath })
      pushAction({ kind: 'create', path: finalPath })
      await refreshSidebar()
      setRenamingPath(finalPath)
    } catch (e) {
      window.alert(`Failed to create folder: ${e}`)
    }
  }, [cwd, refreshSidebar, pushAction])

  // Build the file-tree right-click items based on whether we're acting
  // on a single entry, a multi-selection, the empty background, plus the
  // clipboard state. Migrated from a native Tauri popup (which was the
  // migration from the original HTML version) - now back to HTML through
  // the shared ContextMenuShell so direction, alignment, dark-mode and
  // viewport clamping match the other right-click sites.
  const showFileTreeContextMenu = useCallback(
    (req: FsContextMenuRequest, e: React.MouseEvent) => {
      console.info('[glyph file-tree] context menu opening', {
        hasEntry: !!req.entry,
        path: req.entry?.path,
        selectionSize: selection.size,
      })
      const items: ContextMenuItem[] = []

      if (!req.entry) {
        // Background menu - empty sidebar space.
        if (!cwd) {
          // Nothing to offer when no workspace is selected.
          return
        }
        items.push(
          { id: 'new-file', label: i18n.t('chrome:menus.newFile'), action: handleNewFile },
          { id: 'new-folder', label: i18n.t('chrome:menus.newFolder'), action: handleNewFolder },
          { kind: 'separator' },
          {
            id: 'reveal-cwd',
            label: i18n.t('chrome:menus.revealInExplorer'),
            action: () => {
              invoke('reveal_in_file_manager', { path: cwd, select: false }).catch((err) =>
                window.alert(`Open in File Explorer failed: ${err}`),
              )
            },
          },
        )
        if (fsClipboard && fsClipboard.paths.length > 0) {
          const label =
            fsClipboard.paths.length > 1
              ? `Paste ${fsClipboard.paths.length} items here`
              : 'Paste here'
          items.push({
            id: 'paste-bg',
            label,
            action: async () => {
              for (const src of fsClipboard.paths) {
                const srcSep = src.includes('\\') ? '\\' : '/'
                const fileName = src.slice(src.lastIndexOf(srcSep) + 1)
                const dstSep = cwd.includes('\\') ? '\\' : '/'
                const desired = `${cwd}${dstSep}${fileName}`
                try {
                  const newPath = await invoke<string>('unique_destination', { path: desired })
                  if (fsClipboard.mode === 'copy') {
                    await invoke('copy_path', { source: src, destination: newPath })
                  } else {
                    await invoke('rename_path', { oldPath: src, newPath })
                    pushAction({ kind: 'rename', from: src, to: newPath })
                  }
                } catch (err) {
                  window.alert(`Paste "${fileName}" failed: ${err}`)
                }
              }
              if (fsClipboard.mode === 'cut') setFsClipboard(null)
              await refreshSidebar()
            },
          })
        }
        items.push(
          { kind: 'separator' },
          { id: 'refresh', label: i18n.t('chrome:menus.refresh'), action: () => refreshSidebar() },
        )
      } else {
        const entry = req.entry
        const targets =
          selection.has(entry.path) && selection.size > 1
            ? Array.from(selection)
            : [entry.path]
        const multiSuffix = targets.length > 1 ? ` (${targets.length})` : ''

        if (!entry.is_dir && targets.length === 1) {
          items.push(
            {
              id: 'open-default',
              label: 'Open with default app',
              action: () => {
                invoke('open_with_default_app', { path: entry.path }).catch((err) =>
                  window.alert(`Open failed: ${err}`),
                )
              },
            },
            {
              id: 'open-viewer',
              label: 'Open viewer',
              action: () => setViewerState({ path: entry.path }),
            },
            {
              id: 'open-edit',
              label: 'Edit',
              action: () => setViewerState({ path: entry.path, edit: true }),
            },
            { kind: 'separator' },
          )
        }

        items.push(
          {
            id: 'reveal-entry',
            label: i18n.t('chrome:menus.revealInExplorer'),
            action: () => {
              invoke('reveal_in_file_manager', {
                path: entry.path,
                select: !entry.is_dir,
              }).catch((err) => window.alert(`Open in File Explorer failed: ${err}`))
            },
          },
          { kind: 'separator' },
        )

        if (targets.length > 0) {
          items.push(
            {
              id: 'insert-paths',
              label:
                targets.length > 1
                  ? `Insert ${targets.length} @paths into composer`
                  : 'Insert @path into composer',
              action: () => {
                const combined = targets.map((p) => `@${p}`).join('\n')
                setPendingInsert(combined)
              },
            },
            { kind: 'separator' },
          )
        }

        if (targets.length === 1) {
          items.push({
            id: 'rename',
            label: i18n.t('chrome:menus.rename'),
            action: () => setRenamingPath(entry.path),
          })
        }
        items.push(
          {
            id: 'duplicate',
            label: targets.length > 1 ? `Duplicate ${targets.length}` : 'Duplicate',
            action: async () => {
              let lastNewPath: string | null = null
              for (const src of targets) {
                try {
                  const newPath = await invoke<string>('unique_destination', { path: src })
                  await invoke('copy_path', { source: src, destination: newPath })
                  lastNewPath = newPath
                } catch (err) {
                  window.alert(`Duplicate failed: ${err}`)
                }
              }
              await refreshSidebar()
              if (targets.length === 1 && lastNewPath) {
                setRenamingPath(lastNewPath)
              }
            },
          },
          {
            id: 'copy',
            label: `${i18n.t('chrome:menus.copy')}${multiSuffix}`,
            action: () => setFsClipboard({ paths: targets, mode: 'copy' }),
          },
          {
            id: 'cut',
            label: `Cut${multiSuffix}`,
            action: () => setFsClipboard({ paths: targets, mode: 'cut' }),
          },
        )

        if (entry.is_dir && fsClipboard && fsClipboard.paths.length > 0) {
          const pasteLabel =
            fsClipboard.paths.length > 1
              ? `Paste ${fsClipboard.paths.length} items into "${entry.name}"`
              : `Paste into "${entry.name}"`
          items.push({
            id: 'paste-into',
            label: pasteLabel,
            action: async () => {
              for (const src of fsClipboard.paths) {
                const srcSep = src.includes('\\') ? '\\' : '/'
                const fileName = src.slice(src.lastIndexOf(srcSep) + 1)
                const dstSep = entry.path.includes('\\') ? '\\' : '/'
                const desired = `${entry.path}${dstSep}${fileName}`
                try {
                  const newPath = await invoke<string>('unique_destination', { path: desired })
                  if (fsClipboard.mode === 'copy') {
                    await invoke('copy_path', { source: src, destination: newPath })
                  } else {
                    await invoke('rename_path', { oldPath: src, newPath })
                    pushAction({ kind: 'rename', from: src, to: newPath })
                  }
                } catch (err) {
                  window.alert(`Paste "${fileName}" failed: ${err}`)
                }
              }
              if (fsClipboard.mode === 'cut') setFsClipboard(null)
              await refreshSidebar()
            },
          })
        }

        // Delete is destructive (trash recovers it). 'danger' tone renders
        // the row in red so the user has a chance to notice before clicking.
        items.push(
          { kind: 'separator' },
          {
            id: 'delete',
            tone: 'danger',
            label:
              targets.length > 1
                ? `Delete ${targets.length} items (to trash)`
                : entry.is_dir
                ? `Delete folder (to trash)`
                : `Delete (to trash)`,
            action: async () => {
              const confirmed = window.confirm(
                targets.length > 1
                  ? i18n.t('modals:trash.confirmMany', { count: targets.length })
                  : entry.is_dir
                  ? i18n.t('modals:trash.confirmFolder', { name: entry.name })
                  : i18n.t('modals:trash.confirmOne', { name: entry.name }),
              )
              if (!confirmed) return
              for (const path of targets) {
                try {
                  const trashPath = await invoke<string>('move_to_trash', { path })
                  pushAction({
                    kind: 'delete',
                    originalPath: path,
                    trashPath,
                  })
                } catch (err) {
                  window.alert(`Delete failed for ${path}: ${err}`)
                }
              }
              setSelection(new Set())
              await refreshSidebar()
            },
          },
        )
      }

      openContextMenu(e, items, 'file-tree')
    },
    [
      cwd,
      fsClipboard,
      selection,
      refreshSidebar,
      pushAction,
      handleNewFile,
      handleNewFolder,
      openContextMenu,
    ],
  )

  // (Legacy HTML ctxItems useMemo deleted - file-tree menu is native now.)

  // Commit an inline rename. Builds the new path from the entry's directory
  // and the new name, calls the Rust command, and pushes the action onto
  // the undo stack.
  const handleRenameCommit = useCallback(
    async (entry: FsEntry, newName: string) => {
      setRenamingPath(null)
      const sep = entry.path.includes('\\') ? '\\' : '/'
      const idx = entry.path.lastIndexOf(sep)
      const parent = entry.path.slice(0, idx)
      const newPath = `${parent}${sep}${newName}`
      if (newPath === entry.path) return
      try {
        await invoke('rename_path', { oldPath: entry.path, newPath })
        pushAction({ kind: 'rename', from: entry.path, to: newPath })
        await refreshSidebar()
      } catch (e) {
        window.alert(`Rename failed: ${e}`)
      }
    },
    [refreshSidebar, pushAction]
  )

  const handleRenameCancel = useCallback(() => {
    setRenamingPath(null)
  }, [])

  // Selection logic. Plain click selects just one. Ctrl/Cmd+Click toggles a
  // path in/out of the selection. Shift+Click selects a range from the last
  // anchor to the current path within the top-level visible entries.
  const handleSelect = useCallback(
    (path: string, e: React.MouseEvent) => {
      if (e.ctrlKey || e.metaKey) {
        setSelection((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
        lastSelectedRef.current = path
        return
      }
      if (e.shiftKey && lastSelectedRef.current && sidebarEntries) {
        const flat = sidebarEntries.map((entry) => entry.path)
        const a = flat.indexOf(lastSelectedRef.current)
        const b = flat.indexOf(path)
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a]
          setSelection(new Set(flat.slice(lo, hi + 1)))
          return
        }
      }
      setSelection(new Set([path]))
      lastSelectedRef.current = path
    },
    [sidebarEntries]
  )

  const handleClearSelection = useCallback(() => {
    setSelection(new Set())
    lastSelectedRef.current = null
  }, [])

  const handleSetSelection = useCallback((next: Set<string>) => {
    setSelection(next)
    // Anchor on the last-added entry so subsequent shift-clicks make sense.
    const arr = Array.from(next)
    lastSelectedRef.current = arr[arr.length - 1] ?? null
  }, [])

  // Sidebar keyboard nav: arrow keys move focus through visible nodes (using
  // DOM order via [data-fs-path]), Shift+arrows extend selection, Ctrl+A
  // select all, Enter triggers the default action (open viewer / toggle
  // folder), F2 starts rename, Delete moves to trash. Skipped when the
  // user is typing in an input/textarea.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Skip all sidebar keyboard nav when the user is editing text anywhere
      // (composer, inline rename, CodeMirror in the file viewer, etc.).
      if (isEditingSurface(e)) return
      if (!sidebarOpen) return

      const nodes = Array.from(document.querySelectorAll('[data-fs-path]'))
      const paths = nodes
        .map((n) => n.getAttribute('data-fs-path'))
        .filter((p): p is string => !!p)
      if (paths.length === 0) return

      const current = lastSelectedRef.current
      const currIdx = current ? paths.indexOf(current) : -1

      const moveTo = (idx: number, extend: boolean) => {
        const clamped = Math.max(0, Math.min(paths.length - 1, idx))
        const newPath = paths[clamped]
        if (extend) {
          setSelection((prev) => new Set([...prev, newPath]))
        } else {
          setSelection(new Set([newPath]))
        }
        lastSelectedRef.current = newPath
        ;(nodes[clamped] as HTMLElement).scrollIntoView({ block: 'nearest' })
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault()
        moveTo((currIdx < 0 ? 0 : currIdx + 1), e.shiftKey)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        moveTo((currIdx < 0 ? 0 : currIdx - 1), e.shiftKey)
      } else if (e.key === 'Home') {
        e.preventDefault()
        moveTo(0, e.shiftKey)
      } else if (e.key === 'End') {
        e.preventDefault()
        moveTo(paths.length - 1, e.shiftKey)
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        setSelection(new Set(paths))
      } else if (e.key === 'Enter' && currIdx >= 0) {
        e.preventDefault()
        ;(nodes[currIdx] as HTMLElement).click()
      } else if (e.key === 'F2' && current) {
        e.preventDefault()
        setRenamingPath(current)
      } else if (e.key === 'Delete' && selection.size > 0) {
        e.preventDefault()
        ;(async () => {
          const targets = Array.from(selection)
          const confirmed = window.confirm(
            targets.length > 1
              ? i18n.t('modals:trash.confirmManyShort', { count: targets.length })
              : i18n.t('modals:trash.confirmOneShort', { name: targets[0].split(/[\\/]/).pop() ?? '' })
          )
          if (!confirmed) return
          for (const path of targets) {
            try {
              const trashPath = await invoke<string>('move_to_trash', { path })
              pushAction({ kind: 'delete', originalPath: path, trashPath })
            } catch (err) {
              window.alert(`Delete failed for ${path}: ${err}`)
            }
          }
          setSelection(new Set())
          await refreshSidebar()
        })()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen, selection, refreshSidebar, pushAction])

  // Load persisted sessions on mount. Two paths matter here:
  //   1. Pending-session handoff (drag-out / pop-out from another window):
  //      glyph_take_pending_session returns a single Session JSON if this
  //      window was spawned to receive a transferred tab. That becomes
  //      the only session in the new window - we don't merge with disk
  //      because state-<label>.json hasn't been written for this label
  //      yet (and even if it had been from a previous spawn, the user
  //      explicitly dragged a fresh tab here so we honor that intent).
  //   2. Normal startup: load state-<label>.json (state.json for the
  //      main window). Handles legacy plain-array shape AND the wrapper
  //      object { sessions, undoStack, redoStack, archivedSessions }.
  useEffect(() => {
    const win = getCurrentWebviewWindow()
    const label = win.label
     
    console.info('[glyph window] mount - window label =', label)
    ;(async () => {
      try {
        // Check for a pending session first. Returns null when none - most
        // mounts (including the main window's initial mount) go this way.
        const pending = await invoke<unknown>('glyph_take_pending_session', { label })
        if (pending) {
           
          console.info('[glyph window] inflating pending session', { label })
          const sess = fromPersisted(pending)
          setSessions([sess])
          setActiveUid(sess.uid)
          // Reset session counter to derive new tabs from the current title
          // if it looks like "שיחה N", or from 1 otherwise.
          // Match both locales — sessions persisted in one language can
          // still hydrate the counter when reopened in the other.
          const m = /^(?:שיחה|Session) (\d+)$/.exec(sess.title)
          sessionCounter.current = m ? parseInt(m[1], 10) : 1
          // Still load anything else that might have been persisted for
          // this window label (archivedSessions, undo/redo) - they belong
          // to this window and we don't want to lose them.
          try {
            const data = await invoke<unknown>('load_sessions')
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              const obj = data as {
                undoStack?: unknown[]
                redoStack?: unknown[]
                archivedSessions?: unknown[]
              }
              if (Array.isArray(obj.undoStack))
                setUndoStack(obj.undoStack as FsAction[])
              if (Array.isArray(obj.redoStack))
                setRedoStack(obj.redoStack as FsAction[])
              if (Array.isArray(obj.archivedSessions)) {
                setArchivedSessions(obj.archivedSessions.map(fromPersisted))
              }
            }
          } catch {
            // ignore - pending path is the source of truth
          }
          setHasLoaded(true)
          return
        }
      } catch (e) {
         
        console.error('[glyph window] glyph_take_pending_session failed:', e)
      }
      // PR-4: respect the user's restoreLastSessions toggle. We
      // pre-parse glyph-settings.json synchronously before hitting
      // load_sessions so the opt-out arrives before any state writes.
      // The double-parse (this effect + the dedicated settings-load
      // effect) is intentional - 30 bytes of JSON, not worth a
      // module-level singleton.
      try {
        const raw = await invoke<string | null>('load_glyph_settings')
        if (raw) {
          const parsed = JSON.parse(raw) as { window?: { restoreLastSessions?: boolean } }
          if (parsed?.window?.restoreLastSessions === false) {
            console.info(
              '[glyph window] restoreLastSessions=false - skipping session hydration'
            )
            setHasLoaded(true)
            return
          }
        }
      } catch (e) {
        console.warn(
          '[glyph window] settings precheck failed; continuing with restore',
          e
        )
      }
      // Standard load path.
      try {
        const data = await invoke<unknown>('load_sessions')
        let sessionsArr: unknown[] = []
        if (Array.isArray(data)) {
          sessionsArr = data
        } else if (data && typeof data === 'object') {
          const obj = data as {
            sessions?: unknown[]
            undoStack?: unknown[]
            redoStack?: unknown[]
            archivedSessions?: unknown[]
            // Step 3c: layout overrides from prior session. Shape matches
            // `Record<TabId, TabLayoutOverride>`; cast lazily and let the
            // gc + orphan-promote effects fix anything that doesn't match
            // the current sessions[].
            tabLayouts?: unknown
          }
          sessionsArr = obj.sessions ?? []
          if (Array.isArray(obj.undoStack))
            setUndoStack(obj.undoStack as FsAction[])
          if (Array.isArray(obj.redoStack))
            setRedoStack(obj.redoStack as FsAction[])
          if (Array.isArray(obj.archivedSessions)) {
            setArchivedSessions(obj.archivedSessions.map(fromPersisted))
          }
          if (
            obj.tabLayouts &&
            typeof obj.tabLayouts === 'object' &&
            !Array.isArray(obj.tabLayouts)
          ) {
            const hydrated = obj.tabLayouts as Record<string, TabLayoutOverride>
             
            console.info('[panes runtime] hydrate tabLayouts', {
              tabCount: Object.keys(hydrated).length,
            })
            setTabLayouts(hydrated)
          }
        }
        if (sessionsArr.length > 0) {
          const loaded = sessionsArr.map(fromPersisted)
          setSessions(loaded)
          // Step 3c: prefer the last *primary* (tab session) as the
          // initial active uid — falls back to the very last session if
          // every loaded session is somehow a secondary pane (shouldn't
          // happen with the orphan-promote effect but defensive).
          const lastPrimary =
            [...loaded].reverse().find((s) => !s.parentTabId) ??
            loaded[loaded.length - 1]
          setActiveUid(lastPrimary.uid)
          const max = loaded.reduce((acc, s) => {
            // Match both locales — see comment near the pending-session
            // path above.
            const m = /^(?:שיחה|Session) (\d+)$/.exec(s.title)
            return m ? Math.max(acc, parseInt(m[1], 10)) : acc
          }, 1)
          sessionCounter.current = max
        }
      } catch (e) {
         
        console.error('[glyph window] load_sessions failed:', e)
      } finally {
        setHasLoaded(true)
      }
    })()
  }, [])

  // Forward-ref to handleNewSession (declared later). Same pattern as
  // fireSendRef / handleCloseSessionRef - avoids the TDZ that direct
  // closure capture would hit inside this useEffect.
  const handleNewSessionRef = useRef<(() => void) | null>(null)

  // System tray "שיחה חדשה" → new tab in the main window. Tauri emits a
  // window-scoped event; we listen here and call through the ref so the
  // result is identical to clicking the + tab.
  useEffect(() => {
    let cleanup: UnlistenFn | undefined
    ;(async () => {
      try {
        cleanup = await listen('glyph:tray-new-tab', () => {
           
          console.info('[glyph tray] event glyph:tray-new-tab → handleNewSession()')
          handleNewSessionRef.current?.()
        })
      } catch (e) {
         
        console.error('[glyph tray] listen() setup failed:', e)
      }
    })()
    return () => {
      if (cleanup) cleanup()
    }
  }, [])

  // Spare-claim listener. When this window is a pre-warmed spare being
  // CLAIMED by a tab tear-off, Rust emits `glyph:reload-session` to us
  // right before showing the window. The React app already mounted with
  // a placeholder empty session; we drop that and replace with the
  // session the user just dragged in. Without this listener the spare
  // would stay empty even though Rust stashed a payload for it.
  useEffect(() => {
    const win = getCurrentWebviewWindow()
    const label = win.label
    let cleanup: UnlistenFn | undefined
    ;(async () => {
      try {
        cleanup = await listen<string>('glyph:reload-session', async () => {
           
          console.info('[glyph window] reload-session event received', { label })
          try {
            const pending = await invoke<unknown>('glyph_take_pending_session', { label })
            if (!pending) {
               
              console.info('[glyph window] reload-session fired but no pending payload')
              return
            }
            const sess = fromPersisted(pending)
             
            console.info('[glyph window] CLAIMED - replacing sessions with torn-off tab', {
              title: sess.title,
              messages: sess.messages.length,
            })
            setSessions([sess])
            setActiveUid(sess.uid)
            // Match both locales — sessions persisted in one language can
          // still hydrate the counter when reopened in the other.
          const m = /^(?:שיחה|Session) (\d+)$/.exec(sess.title)
            sessionCounter.current = m ? parseInt(m[1], 10) : 1
          } catch (e) {
             
            console.error('[glyph window] reload-session handling failed:', e)
          }
        })
      } catch (e) {
         
        console.error('[glyph window] reload-session listen() setup failed:', e)
      }
    })()
    return () => {
      if (cleanup) cleanup()
    }
  }, [])

  // Save sessions on a debounce. Sessions are saved with 200ms debounce
  // (chatty but harmless coalescing of message updates).
  //
  // Step 3c persists `tabLayouts` alongside sessions so split layouts
  // survive a restart. The Rust side handles the payload as
  // `serde_json::Value` — any extra fields round-trip without typed
  // changes — so this is purely a React-side addition.
  useEffect(() => {
    if (!hasLoaded) return
    const timer = setTimeout(() => {
      const payload = {
        sessions: sessions.map(toPersistable),
        undoStack,
        redoStack,
        archivedSessions: archivedSessions.map(toPersistable),
        tabLayouts,
      }
      invoke('save_sessions', { sessions: payload }).catch((e) =>
        console.error('save_sessions failed:', e)
      )
    }, 200)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- justified: undoStack/redoStack are intentionally NOT deps — the next effect below saves them immediately (no debounce). This effect reads the LATEST snapshot via closure when it fires for other reasons (sessions/archive/layout), which is correct: every save flushes a consistent payload.
  }, [sessions, archivedSessions, tabLayouts, hasLoaded])

  // Save undo/redo immediately (no debounce) when they change. The action that
  // just happened may trigger a Tauri dev rebuild (file watcher), which kills
  // the app - we need to flush before that happens so undo survives the restart.
  useEffect(() => {
    if (!hasLoaded) return
    const payload = {
      sessions: sessions.map(toPersistable),
      undoStack,
      redoStack,
      tabLayouts,
    }
    invoke('save_sessions', { sessions: payload }).catch((e) =>
      console.error('save_sessions failed:', e)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- justified: `sessions`/`tabLayouts` are intentionally NOT deps — the debounced effect above already coalesces session-driven saves. This one fires immediately on undo/redo so the action survives a Tauri dev-rebuild restart.
  }, [undoStack, redoStack, hasLoaded])

  const active = useMemo(
    () => sessions.find((s) => s.uid === activeUid),
    [sessions, activeUid]
  )

  // ── In-session find - scan / scroll / global Ctrl+F ──────────────────
  //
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
      const messages = active?.messages ?? []
      const result = findMatchesInSession(messages, findOpts, findPattern)
      // Privacy: log the query LENGTH and result shape, never the query
      // text itself - the find input can contain anything the user has
      // pasted, including secrets.
      console.info('[glyph find] scan done', {
        len: findQuery.length,
        opts: findOpts,
        matchCount: result.matches.length,
        status: result.status,
        durationMs: Math.round(performance.now() - t0),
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
  }, [findOpen, findQuery, findOpts, findPattern, active?.messages, activeUid])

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
  }, [findOpen, findMatches, findActiveIndex, active?.uid, active?.messages.length])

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
  }, [findMatches])

  // Git branch refresh. Fires (a) immediately when the workspace changes,
  // (b) every 15s while the window is focused, and (c) on window focus
  // (so an external `git checkout` updates the statusline as soon as the
  // user comes back to Glyph). null branch when the workspace isn't a
  // git repo (the statusline simply hides the segment).
  //
  // Lives here, after `cwd` and `active` are declared, because the dep
  // array references `cwd` and the effect body references both - placing
  // it earlier in App() would hit the temporal dead zone during render.
  useEffect(() => {
    if (!cwd) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: clears the git-branch segment when no workspace is set; setting to identical null is a React bailout.
      setGitBranch(null)
      return
    }
    let cancelled = false
    const refresh = async () => {
      try {
        const branch = await invoke<string | null>('glyph_git_current_branch', { cwd })
        if (cancelled) return
         
        console.info('[glyph git-branch] refreshed', { cwd, branch })
        setGitBranch(branch ?? null)
      } catch (e) {
        if (cancelled) return
         
        console.error('[glyph git-branch] refresh failed:', e)
        setGitBranch(null)
      }
    }
    void refresh()
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    const intervalId = window.setInterval(() => {
      if (document.hasFocus()) void refresh()
    }, 15_000)
    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
      window.clearInterval(intervalId)
    }
  }, [cwd])

  // Workspace-files index loader for the `@`-typeahead. Re-runs when the
  // workspace changes OR the active session's addedDirs grow (so files
  // inside a freshly added directory show up in the picker without a
  // restart). Doesn't refresh on routine focus - scanning is the costly
  // step for big repos.
  useEffect(() => {
    if (!cwd) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: clears the @-palette file index when no workspace is set; setting to an empty result is the explicit cleared state.
      setWorkspaceFiles({ files: [], truncated: false, total: 0 })
      return
    }
    let cancelled = false
    ;(async () => {
      try {
         
        console.info('[glyph @palette] invoke glyph_list_workspace_files', {
          cwd,
          extra: active?.addedDirs ?? [],
        })
        const result = await invoke<{
          files: string[]
          truncated: boolean
          total: number
        }>('glyph_list_workspace_files', {
          cwd,
          extraDirs: active?.addedDirs ?? [],
        })
        if (cancelled) return
         
        console.info('[glyph @palette] loaded', {
          count: result.files.length,
          truncated: result.truncated,
          total: result.total,
        })
        setWorkspaceFiles(result)
      } catch (e) {
        if (cancelled) return
         
        console.error('[glyph @palette] load failed:', e)
        setWorkspaceFiles({ files: [], truncated: false, total: 0 })
      }
    })()
    return () => {
      cancelled = true
    }
    // active?.addedDirs is referenced via .join because React's shallow
    // compare on an array would re-run this effect on every render that
    // happens to recreate the array; .join produces a stable primitive
    // dependency that only changes when the content actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, (active?.addedDirs ?? []).join('|')])

  // Claude's slash-command / skill / agent / plugin / MCP inventory is an
  // install-wide property, not a per-session one - every tab in the same app
  // talks to the same `claude` binary with the same set of registered things.
  // So we aggregate across all sessions: whichever session most recently
  // received an init (or had its inventory restored from disk) seeds the
  // palette for every other tab, including brand-new tabs that haven't yet
  // sent their first message. The active session is preferred so its own live
  // data wins if it diverges (rare), with other sessions as fallback.
  const globalInventory = useMemo<PaletteInventory>(() => {
    const sources = active
      ? [active, ...sessions.filter((s) => s.uid !== active.uid)]
      : sessions
    const pickFirst = (key: keyof PaletteInventory): string[] => {
      for (const s of sources) {
        const list = s[key]
        if (list && list.length > 0) return list
      }
      return []
    }
    return {
      slashCommands: pickFirst('slashCommands'),
      skills: pickFirst('skills'),
      agents: pickFirst('agents'),
      plugins: pickFirst('plugins'),
      mcpServers: pickFirst('mcpServers'),
    }
  }, [active, sessions])

  // Stable palette items for the `/` typeahead. Recomputed only when the
  // aggregated inventory changes; unrelated re-renders (queue churn, streaming,
  // etc.) don't shuffle palette identity and bust the Composer's filter memo.
  const paletteItems = useMemo(
    () => buildPaletteItems(globalInventory),
    [globalInventory]
  )

  useEffect(() => {
    let cancelled = false
    const unlistenFns: UnlistenFn[] = []

    const register = async <T,>(
      name: string,
      handler: (payload: T) => void
    ): Promise<void> => {
      const fn = await listen<T>(name, (event) => handler(event.payload))
      if (cancelled) fn()
      else unlistenFns.push(fn)
    }

    // AskUserQuestion correction watchdog (see Session.askUserSubmittedAt
    // comment + ASKUSER_WATCHDOG_RE regex). Fires a single corrective
    // follow-up turn when the model post-turn text contains banned wording
    // AND there's a recent successful AskUserQuestion submit. One-shot per
    // arming — `askUserWatchdogFiredAt` blocks re-fire until the next submit.
    const fireAskUserWatchdog = (sessionUid: string) => {
      setSessions((prev) => {
        const target = prev.find((s) => s.uid === sessionUid)
        if (!target) return prev
        const correctivePrompt =
          "[Glyph watchdog] STOP. The previous AskUserQuestion call did NOT fail. " +
          "The user's actual answers are in the tool_result content above, which starts " +
          "with \"User has answered your questions:\". The `is_error=true` flag on that " +
          "tool_result is a Glyph harness routing artifact, NOT a tool failure. " +
          "Re-read the tool_result content, extract the user's selections, and continue " +
          "from those answers. Do NOT claim the tool errored, failed, timed out, or is " +
          "unavailable. Do NOT proceed with defaults. Do NOT fall back to inline " +
          "questions or markdown tables of choices."
        console.info('[harness askUser watchdog fire]', {
          sessionUid,
          claudeSessionId: target.claudeSessionId,
        })
        void invoke('start_session', {
          sessionUid,
          prompt: correctivePrompt,
          resumeId: target.claudeSessionId,
          model: target.selectedModel,
          permissionMode: target.permissionMode,
          effort: target.effort,
          cwd: target.workspaceCwd ?? null,
          agent: target.selectedAgent,
          addedDirs: target.addedDirs ?? [],
          accountId: target.accountId ?? null,
        }).catch((e) => {
          console.error('[harness askUser watchdog fire failed]', e)
        })
        // Flip isStreaming so the UI shows the spinner for the corrective
        // turn — keeps the user from typing into a chat that's about to
        // start streaming. The sdk:result for the corrective will clear it.
        return prev.map((s) =>
          s.uid === sessionUid
            ? { ...s, isStreaming: true, streamStartedAt: Date.now() }
            : s
        )
      })
    }

    // Arm the watchdog when an AskUserQuestionCard reports a successful
    // submit. We reset `askUserWatchdogFiredAt` so a second arming after a
    // second AskUserQuestion can re-trigger correction.
    const onAskUserSubmitted = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionUid: string }>).detail
      if (!detail?.sessionUid) return
      console.info('[harness askUser watchdog arm]', {
        sessionUid: detail.sessionUid,
      })
      setSessions((prev) =>
        prev.map((s) =>
          s.uid === detail.sessionUid
            ? {
                ...s,
                askUserSubmittedAt: Date.now(),
                askUserWatchdogFiredAt: undefined,
              }
            : s
        )
      )
    }
    window.addEventListener('glyph:askuser-submitted', onAskUserSubmitted)
    unlistenFns.push(() =>
      window.removeEventListener('glyph:askuser-submitted', onAskUserSubmitted)
    )

    register<{
      session_uid: string
      subtype: string
      data: {
        session_id?: string
        model?: string
        slash_commands?: string[]
        skills?: string[]
        agents?: string[]
        plugins?: Array<{ name?: string }>
        mcp_servers?: Array<{ name?: string; status?: string }>
      }
    }>('sdk:system', (payload) => {
      // v0.2 #1: compaction divider. claude emits `system/compact_boundary`
      // when it auto-summarizes context to free tokens. We render a
      // notice so the user knows the conversation got rewritten under
      // the hood (and any earlier-message references in the model's
      // memory might be summaries, not verbatim). See
      // _plans/2026-05-20-stream-json-observed-contract.md.
      if (payload.subtype === 'compact_boundary') {
        console.info('[stream system] compact_boundary', {
          sessionUid: payload.session_uid,
        })
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== payload.session_uid
              ? s
              : {
                  ...s,
                  messages: [
                    ...s.messages,
                    {
                      id: crypto.randomUUID(),
                      role: 'notice' as Role,
                      text: '── Conversation summarized · ' +
                        new Date().toLocaleTimeString() +
                        ' ──',
                    },
                  ],
                }
          )
        )
        return
      }
      // v0.2 #3: hook events. Only present when --include-hook-events
      // is on (Settings → Claude Coverage). We render each hook as a
      // notice so the user can correlate hook activity with what claude
      // is doing. `hook_started` / `hook_response` pair by `hook_id`
      // when present; for v0.2 we keep it simple and surface each
      // event independently. Aggregation by hook_id is a future polish
      // if the noise becomes a problem.
      if (
        payload.subtype === 'hook_started' ||
        payload.subtype === 'hook_response'
      ) {
        const data = payload.data as {
          hook_id?: string
          hook_name?: string
          status?: string
          exit_code?: number
        }
        console.info('[stream system] hook', {
          sessionUid: payload.session_uid,
          subtype: payload.subtype,
          hookId: data?.hook_id,
          hookName: data?.hook_name,
        })
        const arrow = payload.subtype === 'hook_started' ? '▶' : '◀'
        const name = data?.hook_name ?? data?.hook_id ?? '(unknown hook)'
        const trailing =
          payload.subtype === 'hook_response'
            ? typeof data?.exit_code === 'number'
              ? ` · exit ${data.exit_code}`
              : data?.status
              ? ` · ${data.status}`
              : ''
            : ''
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== payload.session_uid
              ? s
              : {
                  ...s,
                  messages: [
                    ...s.messages,
                    {
                      id: crypto.randomUUID(),
                      role: 'notice' as Role,
                      text: `${arrow} hook ${name}${trailing}`,
                    },
                  ],
                }
          )
        )
        return
      }
      // v0.2 #2: api_retry. claude emits `system/api_retry` when an
      // Anthropic API call retries — usually transient network blips,
      // sometimes a sign of throttling. Notice so the user knows why
      // their turn paused. The exact wire shape varies; we surface
      // attempt count + reason if present, otherwise a generic line.
      if (payload.subtype === 'api_retry') {
        const data = payload.data as {
          attempt?: number
          reason?: string
          message?: string
        }
        console.info('[stream system] api_retry', {
          sessionUid: payload.session_uid,
          attempt: data?.attempt,
          reason: data?.reason,
        })
        const detail =
          (typeof data?.reason === 'string' && data.reason) ||
          (typeof data?.message === 'string' && data.message) ||
          'transient API error'
        const attemptN = typeof data?.attempt === 'number' ? data.attempt : null
        const text = attemptN
          ? `⟲ Claude API retrying (attempt ${attemptN}) · ${detail}`
          : `⟲ Claude API retrying · ${detail}`
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== payload.session_uid
              ? s
              : {
                  ...s,
                  messages: [
                    ...s.messages,
                    {
                      id: crypto.randomUUID(),
                      role: 'notice' as Role,
                      text,
                    },
                  ],
                }
          )
        )
        return
      }
      if (payload.subtype !== 'init') return
      // Pull names out of the heterogeneously-shaped plugin/MCP entries so the
      // palette layer can treat every inventory uniformly as `string[]`.
      const pluginNames =
        payload.data?.plugins
          ?.map((p) => p?.name)
          .filter((n): n is string => typeof n === 'string' && n.length > 0) ?? []
      const mcpNames =
        payload.data?.mcp_servers
          ?.map((m) => m?.name)
          .filter((n): n is string => typeof n === 'string' && n.length > 0) ?? []
      // Each inventory follows the same "only overwrite when the new list is
      // non-empty" rule the existing slashCommands branch already uses - a
      // later init message for the same session never clobbers a populated
      // list with an empty one.
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            claudeSessionId: payload.data?.session_id ?? s.claudeSessionId,
            model: payload.data?.model ?? s.model,
            slashCommands:
              payload.data?.slash_commands && payload.data.slash_commands.length > 0
                ? payload.data.slash_commands
                : s.slashCommands,
            skills:
              payload.data?.skills && payload.data.skills.length > 0
                ? payload.data.skills
                : s.skills,
            agents:
              payload.data?.agents && payload.data.agents.length > 0
                ? payload.data.agents
                : s.agents,
            plugins: pluginNames.length > 0 ? pluginNames : s.plugins,
            mcpServers: mcpNames.length > 0 ? mcpNames : s.mcpServers,
          }
        })
      )
    })

    // Phase 1.5: MCP permission bridge. claude calls our in-process MCP server
    // BEFORE executing any tool; the server emits this event for tools that
    // need UI (AskUserQuestion / ExitPlanMode / Skill / Task* — anything not
    // in mcp.rs's AUTO_ALLOW list). We create a tool-bubble in the chat
    // bearing the bridge's request_id so the card's submit handler can route
    // through glyph_respond_permission instead of send_tool_result. The
    // matching sdk:tool_use that fires later from the assistant stream is a
    // no-op: a permission_request bubble already exists for this turn.
    register<{
      request_id: string
      tool_name: string
      tool_input: Record<string, unknown>
    }>('glyph:permission_request', (payload) => {
      console.info('[harness tool render] permission_request', {
        name: payload.tool_name,
        request_id: payload.request_id,
        inputKeys: Object.keys(payload.tool_input ?? {}),
      })
      setSessions((prev) => {
        if (prev.length === 0) return prev
        // Route to the correct session. The MCP wire doesn't carry a
        // session_uid (the bridge is process-scoped), so we match the
        // request against running state in this order:
        //   1. Session whose latest message is a running tool_use of the
        //      matching name with no permission_request_id yet — that's
        //      the bubble waiting to be upgraded (sdk:tool_use fires
        //      BEFORE glyph:permission_request).
        //   2. Any session currently streaming — the permission request
        //      had to come from one of those.
        //   3. First session — last-resort fallback so the request still
        //      surfaces somewhere instead of being silently dropped.
        //
        // Previously this always picked index 0, which was wrong as soon
        // as the user had more than one tab and the active claude process
        // wasn't tab 0. Symptom: AskUserQuestion card opened without a
        // permission_request_id, so submit() fell into the send_tool_result
        // path, which errored with "no session <uid>" because the active
        // tab's UID wasn't in the ChildRegistry under the index-0 session
        // — Yoav reported this 2026-05-20.
        const matchesTool = (s: Session) => {
          const last = s.messages[s.messages.length - 1]
          return (
            !!last &&
            last.role === 'tool' &&
            !!last.tool &&
            last.tool.status === 'running' &&
            last.tool.name === payload.tool_name &&
            !last.tool.permission_request_id
          )
        }
        let targetIdx = prev.findIndex(matchesTool)
        if (targetIdx === -1) targetIdx = prev.findIndex((s) => s.isStreaming)
        if (targetIdx === -1) targetIdx = 0
        console.info('[harness tool render] permission_request route', {
          name: payload.tool_name,
          request_id: payload.request_id,
          targetSessionUid: prev[targetIdx]?.uid,
          matchedByTool: matchesTool(prev[targetIdx]),
        })
        return prev.map((s, i) => {
          if (i !== targetIdx) return s
          // Upgrade an existing tool bubble in place when one matches.
          const msgs = [...s.messages]
          const last = msgs[msgs.length - 1]
          if (
            last &&
            last.role === 'tool' &&
            last.tool &&
            last.tool.status === 'running' &&
            last.tool.name === payload.tool_name &&
            !last.tool.permission_request_id
          ) {
            msgs[msgs.length - 1] = {
              ...last,
              tool: {
                ...last.tool,
                permission_request_id: payload.request_id,
                input: payload.tool_input,
              },
            }
            return { ...s, messages: msgs }
          }
          // No matching running bubble in this session — create a new one
          // (permission request arrived before sdk:tool_use, or we fell
          // back via the streaming-session heuristic).
          return {
            ...s,
            messages: [
              ...msgs,
              {
                id: crypto.randomUUID(),
                role: 'tool',
                text: '',
                tool: {
                  name: payload.tool_name,
                  input: payload.tool_input,
                  status: 'running',
                  permission_request_id: payload.request_id,
                },
              },
            ],
          }
        })
      })
    })

    register<{
      session_uid: string
      tool_name: string
      input: Record<string, unknown>
      tool_use_id: string
      parent_tool_use_id?: string | null
    }>('sdk:tool_use', (payload) => {
      console.info('[harness tool render] tool_use', {
        name: payload.tool_name,
        id: payload.tool_use_id,
        parentId: payload.parent_tool_use_id ?? null,
        inputKeys: Object.keys(payload.input ?? {}),
      })
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          // Phase 2 polish: Task* family aggregates into one synthetic
          // __GlyphTasksPanel__ bubble per consecutive run. If the last
          // message is already that panel, append a new row. If the last
          // message is an individual Task* tool bubble (which could only
          // exist if it was the FIRST one before the aggregator activated),
          // we should never reach here — but as a safety, upgrade it.
          if (TASK_FAMILY_TOOLS.has(payload.tool_name)) {
            const msgs = [...s.messages]
            const last = msgs[msgs.length - 1]
            const newRow: TasksPanelRow = {
              id: crypto.randomUUID(),
              toolUseId: payload.tool_use_id,
              toolName: payload.tool_name,
              summary: summarizeTaskCall(payload.tool_name, payload.input),
              status: 'running',
              timestamp: Date.now(),
            }
            if (
              last &&
              last.role === 'tool' &&
              last.tool &&
              last.tool.name === TASKS_PANEL_TOOL_NAME
            ) {
              const existing = (last.tool.input as unknown as TasksPanelInput).rows || []
              msgs[msgs.length - 1] = {
                ...last,
                tool: {
                  ...last.tool,
                  status: 'running',
                  input: { rows: [...existing, newRow] } as unknown as Record<
                    string,
                    unknown
                  >,
                },
              }
              return { ...s, messages: msgs }
            }
            // No active panel → create one with this row as the seed.
            return {
              ...s,
              messages: [
                ...msgs,
                {
                  id: crypto.randomUUID(),
                  role: 'tool',
                  text: '',
                  tool: {
                    name: TASKS_PANEL_TOOL_NAME,
                    input: { rows: [newRow] } as unknown as Record<
                      string,
                      unknown
                    >,
                    status: 'running',
                  },
                },
              ],
            }
          }
          // Default path: every non-Task* tool creates its own bubble.
          // v0.2 #5: capture parent_tool_use_id so the bubble renderer
          // can badge subagent-emitted tool calls.
          return {
            ...s,
            messages: [
              ...s.messages,
              {
                id: crypto.randomUUID(),
                role: 'tool',
                text: '',
                tool: {
                  name: payload.tool_name,
                  input: payload.input,
                  status: 'running',
                  tool_use_id: payload.tool_use_id,
                  parent_tool_use_id: payload.parent_tool_use_id ?? undefined,
                },
              },
            ],
          }
        })
      )
    })

    register<{
      session_uid: string
      input: number
      output: number
      cache_read: number
      cache_creation: number
    }>('sdk:tokens', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            liveTokens: {
              input: payload.input,
              output: payload.output,
              cacheRead: payload.cache_read,
              cacheCreation: payload.cache_creation,
            },
          }
        })
      )
    })

    register<{ session_uid: string; tool_use_id: string; success: boolean }>(
      'sdk:tool_result',
      (payload) => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== payload.session_uid) return s
            // Mark the most recent still-running tool bubble as done.
            // Phase 2 polish: if that bubble is the synthetic Tasks panel,
            // we instead update the row whose toolUseId matches; the panel
            // itself stays 'running' so subsequent Task* calls keep
            // appending into it.
            const msgs = [...s.messages]
            for (let i = msgs.length - 1; i >= 0; i--) {
              const m = msgs[i]
              if (!(m.role === 'tool' && m.tool)) continue
              if (m.tool.name === TASKS_PANEL_TOOL_NAME) {
                const rows = (m.tool.input as unknown as TasksPanelInput).rows || []
                let changed = false
                const newRows = rows.map((r) => {
                  if (r.status === 'running' && r.toolUseId === payload.tool_use_id) {
                    changed = true
                    return {
                      ...r,
                      status: payload.success ? ('done' as const) : ('error' as const),
                    }
                  }
                  return r
                })
                if (changed) {
                  msgs[i] = {
                    ...m,
                    tool: {
                      ...m.tool,
                      // Panel as a whole shows 'done' only when no row is
                      // still running; before that, keep status='running'
                      // so the spinner / running indicator reads right.
                      status: newRows.some((r) => r.status === 'running')
                        ? 'running'
                        : 'done',
                      input: { rows: newRows } as unknown as Record<
                        string,
                        unknown
                      >,
                    },
                  }
                  break
                }
                // Panel didn't carry the matching row — fall through to look
                // for a non-Task tool earlier in the list.
                continue
              }
              if (m.tool.status === 'running') {
                msgs[i] = {
                  ...m,
                  tool: {
                    ...m.tool,
                    status: payload.success ? 'done' : 'error',
                  },
                }
                break
              }
            }
            return { ...s, messages: msgs }
          })
        )
      }
    )

    register<{ session_uid: string; text: string }>('sdk:thinking', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            messages: [
              ...s.messages,
              { id: crypto.randomUUID(), role: 'thinking', text: payload.text },
            ],
          }
        })
      )
    })

    register<{ session_uid: string; text: string }>('sdk:assistant', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          return {
            ...s,
            messages: [
              ...s.messages,
              { id: crypto.randomUUID(), role: 'assistant', text: payload.text },
            ],
            // Phase 6a: the canonical full-text assistant message just
            // landed; the streaming ghost bubble is now stale.
            streamingAssistantText: undefined,
          }
        })
      )
    })

    // Phase 6a (2026-05-21): partial-message render. When
    // --include-partial-messages is on, claude emits per-token text
    // deltas before the full sdk:assistant. We accumulate the chunks
    // into a per-session in-progress string and render it as a ghost
    // bubble below the last finalized message. sdk:assistant clears it
    // (replaces with the canonical text); sdk:assistant_stream_done
    // also clears it as a safety net in case sdk:assistant doesn't fire
    // when partials are on (wire shape not yet empirically confirmed).
    //
    // Defense in depth: deltas arriving AFTER the turn has ended (e.g.
    // a stray chunk landing post-sdk:result) are dropped via the
    // `!s.isStreaming` guard. Without that guard, an orphan delta
    // would re-populate `streamingAssistantText` and leave a ghost
    // bubble that nothing clears until the next turn's sdk:result.
    register<{ session_uid: string; text: string }>(
      'sdk:assistant_delta',
      (payload) => {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== payload.session_uid) return s
            if (!s.isStreaming) {
              // Stray delta after the turn ended — log and drop.
              console.warn('[stream partial] dropping delta on idle session', {
                sessionUid: payload.session_uid,
                bytes: payload.text.length,
              })
              return s
            }
            return {
              ...s,
              streamingAssistantText:
                (s.streamingAssistantText ?? '') + payload.text,
            }
          })
        )
      }
    )

    register<{ session_uid: string }>('sdk:assistant_stream_done', (payload) => {
      console.info('[stream partial] stream_done', {
        sessionUid: payload.session_uid,
      })
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          // If sdk:assistant already fired between the last delta and
          // this stop event, streamingAssistantText is already cleared
          // and we have nothing to do. If it didn't fire (some wire
          // variants might suppress it when partials are on), promote
          // the accumulated streaming text to a real assistant message
          // so the conversation isn't left missing what was just typed.
          if (!s.streamingAssistantText) return s
          console.info(
            '[stream partial] promoting streamed text to message (sdk:assistant did not fire)',
            { sessionUid: payload.session_uid, bytes: s.streamingAssistantText.length }
          )
          return {
            ...s,
            messages: [
              ...s.messages,
              {
                id: crypto.randomUUID(),
                role: 'assistant',
                text: s.streamingAssistantText,
              },
            ],
            streamingAssistantText: undefined,
          }
        })
      )
    })

    register<{
      session_uid: string
      session_id: string
      total_cost_usd: number | null
      duration_ms: number | null
      is_error: boolean
      input_tokens: number | null
      output_tokens: number | null
      cache_read_input_tokens: number | null
      cache_creation_input_tokens: number | null
      rate_limit_five_hour_used: number | null
      rate_limit_five_hour_resets_at: number | null
      rate_limit_seven_day_used: number | null
      rate_limit_seven_day_resets_at: number | null
    }>('sdk:result', (payload) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== payload.session_uid) return s
          const cost = payload.total_cost_usd
          const tokens: TokenUsage = {
            input: payload.input_tokens ?? 0,
            output: payload.output_tokens ?? 0,
            cacheRead: payload.cache_read_input_tokens ?? 0,
            cacheCreation: payload.cache_creation_input_tokens ?? 0,
          }
          // Attach cost + tokens + duration to the most recent assistant bubble.
          const messages = [...s.messages]
          for (let i = messages.length - 1; i >= 0; i--) {
            if (messages[i].role === 'assistant' && messages[i].cost === undefined) {
              messages[i] = {
                ...messages[i],
                cost: cost ?? undefined,
                tokens,
                durationMs: payload.duration_ms ?? undefined,
              }
              break
            }
          }
          // Merge incoming rate limits with the existing session value.
          // If a particular window is absent in this payload (e.g. API-key
          // billing) we keep whatever was there from a prior turn rather
          // than wiping it - usage information is sticky between turns.
          const nextRateLimits: Session['rateLimits'] = { ...(s.rateLimits ?? {}) }
          if (payload.rate_limit_five_hour_used != null) {
            nextRateLimits.fiveHour = {
              usedPercentage: payload.rate_limit_five_hour_used,
              resetsAt: payload.rate_limit_five_hour_resets_at,
            }
          }
          if (payload.rate_limit_seven_day_used != null) {
            nextRateLimits.sevenDay = {
              usedPercentage: payload.rate_limit_seven_day_used,
              resetsAt: payload.rate_limit_seven_day_resets_at,
            }
          }
          // AskUserQuestion watchdog — scan the assistant text emitted this
          // turn (everything after the most recent user message) for any of
          // the banned fallback phrasings. If detected AND the session is
          // armed (recent AskUserQuestion submit) AND we haven't already
          // fired for this arming, schedule a single corrective turn.
          const watchdogSubmittedAt = s.askUserSubmittedAt
          const watchdogFiredAt = s.askUserWatchdogFiredAt
          const watchdogArmed =
            !!watchdogSubmittedAt &&
            (!watchdogFiredAt || watchdogFiredAt < watchdogSubmittedAt)
          const watchdogRecent =
            !!watchdogSubmittedAt &&
            Date.now() - watchdogSubmittedAt < 5 * 60 * 1000
          let watchdogShouldFire = false
          if (watchdogArmed && watchdogRecent) {
            let lastUserIdx = -1
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].role === 'user') {
                lastUserIdx = i
                break
              }
            }
            const turnText = messages
              .slice(lastUserIdx + 1)
              .filter((m) => m.role === 'assistant')
              .map((m) => m.text || '')
              .join(' ')
            watchdogShouldFire = ASKUSER_WATCHDOG_RE.test(turnText)
            if (watchdogShouldFire) {
              console.info('[harness askUser watchdog detect]', {
                sessionUid: payload.session_uid,
                snippet: turnText.slice(0, 200),
              })
              setTimeout(() => fireAskUserWatchdog(payload.session_uid), 150)
            }
          }
          return {
            ...s,
            claudeSessionId: payload.session_id || s.claudeSessionId,
            // Phase 6a: defensive cleanup. sdk:assistant_stream_done is
            // the primary clear; this catches the edge where a turn
            // ends without an explicit message_stop (api_retry, etc.).
            streamingAssistantText: undefined,
            totalCost: cost != null ? s.totalCost + cost : s.totalCost,
            totalTokens: {
              input: s.totalTokens.input + tokens.input,
              output: s.totalTokens.output + tokens.output,
              cacheRead: s.totalTokens.cacheRead + tokens.cacheRead,
              cacheCreation: s.totalTokens.cacheCreation + tokens.cacheCreation,
            },
            messages,
            // Per-turn agent: clear after the turn completes unless the user
            // explicitly pinned it. Keeps one-off agent picks from silently
            // leaking into subsequent messages.
            selectedAgent: s.agentPinned ? s.selectedAgent : null,
            isStreaming: false,
            streamStartedAt: null,
            liveTokens: null,
            rateLimits:
              nextRateLimits.fiveHour || nextRateLimits.sevenDay
                ? nextRateLimits
                : s.rateLimits,
            askUserWatchdogFiredAt: watchdogShouldFire
              ? Date.now()
              : s.askUserWatchdogFiredAt,
          }
        })
      )
    })

    register<{ session_uid: string; message: string }>('sdk:error', (payload) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid === payload.session_uid
            ? {
                ...s,
                error: payload.message,
                isStreaming: false,
                streamStartedAt: null,
                liveTokens: null,
                // Phase 6a: drop in-progress streaming text on error
                // so the ghost bubble doesn't hang around next to the
                // error notice.
                streamingAssistantText: undefined,
              }
            : s
        )
      )
    })

    register<{ session_uid: string; message: string }>('sdk:cancelled', (payload) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid === payload.session_uid
            ? {
                ...s,
                isStreaming: false,
                streamStartedAt: null,
                liveTokens: null,
                // Phase 6a: cancellation clears the ghost bubble for
                // the same reason as sdk:error above.
                streamingAssistantText: undefined,
              }
            : s
        )
      )
    })

    // Phase 5: one-time-per-launch version-mismatch notice. We attach
    // this AFTER sdk:result so the notice lands inside an existing
    // conversation (next to the turn that just finished) rather than
    // ahead of any real claude output. The ref-latch makes sure we only
    // ever fire once per Glyph launch — see versionNoticeShownThisLaunchRef.
    // Suppression conditions are logged so an absent notice is debuggable.
    register<{ session_uid: string }>('sdk:result', (payload) => {
      if (versionNoticeShownThisLaunchRef.current) return
      const info = claudeVersionInfoRef.current
      const warnOn =
        glyphSettingsRef.current?.harness?.versionMismatch?.warn !== false
      if (!info || !warnOn || info.status === 'match') {
        if (info && info.status !== 'match') {
          console.info('[harness version mismatch_notice] suppressed', {
            reason: warnOn ? 'no-info-yet' : 'warn-off',
            status: info?.status,
          })
        }
        return
      }
      versionNoticeShownThisLaunchRef.current = true
      console.info('[harness version mismatch_notice] fired', {
        sessionUid: payload.session_uid,
        installed: info.installed,
        testedAgainst: info.testedAgainst,
        status: info.status,
      })
      // Pick the right phrasing per status; English-first body so the
      // technical bits stay grep-friendly, Hebrew preamble for the
      // RTL-first audience.
      const installedShown = info.installed ?? '(unknown)'
      const text =
        info.status === 'newer'
          ? `⚠ Claude CLI ${installedShown} is newer than Glyph's tested-against version ${info.testedAgainst}. New features may surface via the unknown-event path. Open Settings → Claude Coverage to dismiss this warning.`
          : info.status === 'older'
          ? `⚠ Claude CLI ${installedShown} is older than Glyph's tested-against version ${info.testedAgainst}. Some Glyph behavior may expect features your CLI doesn't have. Open Settings → Claude Coverage to dismiss this warning.`
          : `⚠ Claude CLI version could not be determined. Glyph was tested against ${info.testedAgainst}. Open Settings → Claude Coverage to dismiss this warning.`
      setSessions((prev) =>
        prev.map((s) =>
          s.uid !== payload.session_uid
            ? s
            : {
                ...s,
                messages: [
                  ...s.messages,
                  { id: crypto.randomUUID(), role: 'notice' as Role, text },
                ],
              }
        )
      )
    })

    // Phase 6b: vision-rejection notices. Fires once per attached image
    // the encoder refused (oversize, unsupported MIME, read failed,
    // per-turn cap exceeded). The user sees one notice per rejection
    // so they understand why a specific file didn't make it to claude
    // as pixels — the @<path> text-ref still goes through, so the model
    // can still Read the file if it's accessible.
    register<{
      session_uid: string
      path: string
      reason: 'readFailed' | 'oversize' | 'unsupportedMime' | 'cap'
      detail: string
    }>('glyph:vision_rejected', (payload) => {
      console.warn('[vision rejected]', payload)
      const baseName = payload.path.split(/[\\/]/).pop() || payload.path
      const reasonText =
        payload.reason === 'oversize'
          ? `image exceeds 5MB cap`
          : payload.reason === 'unsupportedMime'
          ? `unsupported image type`
          : payload.reason === 'cap'
          ? `per-turn image cap reached`
          : `couldn't read file`
      const text = `⚠ Vision: ${baseName} not sent as pixels (${reasonText}). ${payload.detail}`
      setSessions((prev) =>
        prev.map((s) =>
          s.uid !== payload.session_uid
            ? s
            : {
                ...s,
                messages: [
                  ...s.messages,
                  {
                    id: crypto.randomUUID(),
                    role: 'notice' as Role,
                    text,
                  },
                ],
              }
        )
      )
    })

    // Phase 4 (_plans/2026-05-20-phase4-drift-detector.md): newly-detected
    // gap from the Rust drift module. Append to local state, deduping by
    // id (the wire emits one event per gap, so dupes only happen on
    // re-emit during dev hot-reload of the Rust side).
    register<{ session_uid: string; gap: FeatureGap }>(
      'sdk:feature_gap_added',
      (payload) => {
        console.info('[drift gaps] add', {
          kind: payload.gap.kind,
          name: payload.gap.name,
          status: payload.gap.status,
        })
        setFeatureGaps((prev) => {
          if (prev.some((g) => g.id === payload.gap.id)) return prev
          return [...prev, payload.gap]
        })
      }
    )

    // Phase 3 (harness coverage v0.1): unknown-event surface from the new
    // L1 dispatcher. Fires only when harness.useNewPipeline is on AND the
    // dispatcher couldn't classify a stream-json line. We push a single
    // notice into the session so the user knows Glyph saw something it
    // doesn't recognize. The drift detector in Phase 4 will consume the
    // same event for the gap list — using one event for both keeps the
    // contract narrow. See _plans/2026-05-20-phase3-registry-and-l1-dispatcher.md.
    register<{ session_uid: string; event_key: string; raw: unknown }>(
      'sdk:unknown_event',
      (payload) => {
        console.warn('[harness unknown event]', {
          sessionUid: payload.session_uid,
          eventKey: payload.event_key,
          raw: payload.raw,
        })
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== payload.session_uid
              ? s
              : {
                  ...s,
                  messages: [
                    ...s.messages,
                    {
                      id: crypto.randomUUID(),
                      role: 'notice' as Role,
                      text: `Glyph saw a stream-json event it doesn't recognize yet: ${payload.event_key}. Open the dev console for the raw payload.`,
                    },
                  ],
                }
          )
        )
      }
    )

    return () => {
      cancelled = true
      unlistenFns.forEach((fn) => fn())
    }
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    })
  }, [active?.messages.length])

  // PR-3: new sessions inherit the user's chosen defaults from
  // Settings > Defaults for new sessions. 'inherit' values fall back
  // to whatever the currently-active tab is using (so "open another
  // tab like this one" feels natural); if no tab is active, the
  // listed fallback in DEFAULT_SESSION_DEFAULTS applies. The newSession
  // helper still produces the baseline shape; this wrapper layers
  // the resolved defaults on top.
  const handleNewSession = useCallback(() => {
    sessionCounter.current += 1
    const baseline = newSession(sessionCounter.current)
    const defaults =
      glyphSettings.defaults ?? DEFAULT_SESSION_DEFAULTS
    const resolvedModel: string | null =
      defaults.model === 'inherit'
        ? active?.selectedModel ?? null
        : defaults.model
    const resolvedEffort: Effort | null =
      defaults.effort === 'inherit'
        ? active?.effort ?? null
        : defaults.effort === 'none'
        ? null
        : defaults.effort
    const s: Session = {
      ...baseline,
      selectedModel: resolvedModel,
      permissionMode: defaults.permissionMode,
      effort: resolvedEffort,
    }
    console.info('[glyph settings] new session created with defaults', {
      model: resolvedModel,
      permissionMode: defaults.permissionMode,
      effort: resolvedEffort,
      sourceDefaults: defaults,
    })
    setSessions((prev) => [...prev, s])
    setActiveUid(s.uid)
  }, [glyphSettings.defaults, active])
  // Publish to the forward-ref read by the tray "new tab" event listener
  // at the top of the component. Re-runs every render so the ref always
  // points at the latest closure.
  // eslint-disable-next-line react-hooks/refs -- justified: latest-ref publish for the tray-event listener mounted once on first render; reading .current inside the async tray callback is the documented use of useRef.
  handleNewSessionRef.current = handleNewSession

  // Forward-ref to handleCloseSession - declared later in the file. Same
  // pattern as fireSendRef: useCallback's deps would put the not-yet-
  // initialised name in the temporal dead zone if we included it
  // directly. A ref read at call time always sees the latest value.
  const handleCloseSessionRef = useRef<((uid: string) => void) | null>(null)

  // Step 5d: forward-refs for the pane chord handlers. Same TDZ reason
  // as above — the central keyboard dispatcher above this point dispatches
  // pane chords via these refs so it sees the latest closure (which
  // captures the latest activeTab / activeUid via useCallback) without
  // having to be remounted on every activeTab change.
  const togglePaneZoomRef = useRef<(() => void) | null>(null)
  const closeActivePaneRef = useRef<((paneId?: PaneId) => void) | null>(null)
  const focusPaneInDirectionRef = useRef<
    ((dir: 'left' | 'right' | 'up' | 'down') => void) | null
  >(null)
  const splitActivePaneRef = useRef<
    | ((
        dir: 'row' | 'col',
        position?: 'before' | 'after',
        sourcePaneId?: PaneId,
      ) => void)
    | null
  >(null)

  // Standard tab-management keyboard shortcuts. Browser muscle memory:
  //   Ctrl/Cmd+T      → new tab
  //   Ctrl/Cmd+W      → close active tab
  //   Ctrl/Cmd+Tab    → next tab (cycles)
  //   Ctrl/Cmd+Shift+Tab → previous tab (cycles)
  //   Ctrl/Cmd+1..9   → jump to tab N (clamps to last tab if N > count)
  // These work regardless of which element is focused, because they're
  // chorded with Ctrl/Cmd and don't conflict with typing.

  // Forward-ref to handleSlashAction (declared below). Same pattern as
  // fireSendRef - the keydown effect needs to dispatch /clear via
  // handleSlashAction, but the latter is declared further down.
  const handleSlashActionRef = useRef<
    ((command: string, args?: string) => boolean) | null
  >(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      // Step 5d: pane chords use Alt instead of Ctrl/Cmd (Windows
      // Terminal / Warp convention). Let Alt chords through the
      // dispatcher too so the rebindable system can route them.
      if (!ctrl && !e.altKey) return
      // PR-4: Ctrl+Shift+R safe-mode shortcut. Opens Settings to the
      // Diagnostics pane with the Reset-all confirmation armed. Sits
      // ABOVE the rebindable dispatcher because this chord is
      // deliberately fixed - if the user has rebound their app into
      // chaos, this is the ladder back out. Not in DEFAULT_KEYBINDINGS
      // so it can't be overridden or hidden.
      if (e.shiftKey && (e.key === 'R' || e.key === 'r')) {
        e.preventDefault()
        console.info('[glyph settings] safe-mode shortcut Ctrl+Shift+R')
        setShowSettings(true)
        setSettingsInitialCategory('diagnostics')
        // Arm the reset-all confirmation so one more click does it.
        // The component reads `settingsResetArmed` on mount.
        setSettingsResetArmed(true)
        return
      }
      // PR-3.5: editable keybindings. Compute the canonical chord
      // from the event, look it up against the user's overrides (with
      // DEFAULT_KEYBINDINGS as fallback), and dispatch the matching
      // action. Falling through to the hardcoded branches below
      // covers actions outside the rebindable set (Ctrl+Shift+T
      // reopen-archive, Ctrl+1..9 tab jump).
      const chord = computeChord(e)
      if (chord) {
        const action = resolveAction(chord, glyphSettings.keybindings)
        if (action) {
          // Step 5d: focus-pane chords skip when focus is in an
          // editable element so composer word-navigation (Alt+←/→) keeps
          // working. Skipped chords don't preventDefault — the browser
          // handles the word move. Other actions fire unconditionally.
          if (
            action === 'focusPaneLeft' ||
            action === 'focusPaneRight' ||
            action === 'focusPaneUp' ||
            action === 'focusPaneDown'
          ) {
            const t = e.target as Element | null
            const inEditable =
              !!t &&
              (t.tagName === 'INPUT' ||
                t.tagName === 'TEXTAREA' ||
                (t as HTMLElement).isContentEditable)
            if (inEditable) return
          }
          e.preventDefault()
          console.info('[glyph shortcut] chord → action', { chord, action })
          switch (action) {
            case 'newSession':
              handleNewSession()
              return
            case 'closeSession':
              if (active && handleCloseSessionRef.current) {
                handleCloseSessionRef.current(active.uid)
              }
              return
            case 'nextSession':
            case 'prevSession': {
              // Step 3b fix: cycle through *tab primaries* only, not all
              // sessions. Without this filter Ctrl+Tab on a tab that has
              // a split would land on the secondary pane (which isn't in
              // the tab strip) instead of the next tab.
              const dir = action === 'nextSession' ? 1 : -1
              const cycleList = tabSessions
              const anchor =
                cycleList.findIndex((s) => s.uid === activeUid) >= 0
                  ? activeUid
                  : // If activeUid points at a secondary pane, anchor on
                    // its parent tab so the next-step lands on a neighbor
                    // of the right tab.
                    sessions.find((s) => s.uid === activeUid)?.parentTabId ??
                    activeUid
              const idx = cycleList.findIndex((s) => s.uid === anchor)
              if (idx < 0 || cycleList.length <= 1) return
              const nextIdx =
                (idx + dir + cycleList.length) % cycleList.length
              setActiveUid(cycleList[nextIdx].uid)
              return
            }
            case 'sessionSwitcher':
              setSessionSwitcherOpen(true)
              return
            case 'openSettings':
              setShowSettings((prev) => !prev)
              return
            case 'commandPalette':
              if (rightSidebarOpen) {
                window.dispatchEvent(
                  new CustomEvent('glyph:focus-sidebar-search')
                )
              } else {
                setCommandPaletteOpen(true)
              }
              return
            case 'findInSession':
              // Mirrors the in-place Ctrl+F handler below (12246-ish).
              // The Ctrl+G next/prev siblings stay there because they
              // are not rebindable and depend on the same closure.
              if (!findOpen) {
                findSavedScrollTopRef.current =
                  scrollRef.current?.scrollTop ?? null
                findNavigatedRef.current = false
                setFindOpen(true)
              } else {
                const el = document.querySelector<HTMLInputElement>(
                  'div[role="search"] input[type="text"]'
                )
                el?.focus()
                el?.select()
              }
              return
            case 'clearChat':
              // Same path the Composer's local Ctrl+L hits - dispatch
              // the existing /clear native action. Works regardless of
              // composer focus when routed through here.
              handleSlashActionRef.current?.('clear', '')
              return
            case 'toggleVoice':
              // Voice polish: dispatch a window event the Composer
              // listens to. Voice state (recognizer, listening flag,
              // language) stays owned by the Composer; this just
              // pokes it to toggle from outside its DOM focus.
              // Step 5b: include the focused pane's uid in the payload
              // so only that pane's Composer responds. Web Speech API
              // doesn't support concurrent recognizers — without the
              // filter every PaneSurface's Composer would fight for
              // the mic and break recognition entirely.
              window.dispatchEvent(
                new CustomEvent('glyph:toggle-voice', {
                  detail: { sessionUid: activeUid },
                }),
              )
              return
            // Step 5d: pane chords — defaults are Alt+*, all rebindable.
            // Editable-target guard for focus chords runs above, before
            // preventDefault; here we just dispatch. Refs are used so
            // this effect doesn't have to remount on every activeTab
            // change — see togglePaneZoomRef declaration above.
            case 'togglePaneZoom':
              togglePaneZoomRef.current?.()
              return
            case 'closePane':
              closeActivePaneRef.current?.()
              return
            case 'focusPaneLeft':
              focusPaneInDirectionRef.current?.('left')
              return
            case 'focusPaneRight':
              focusPaneInDirectionRef.current?.('right')
              return
            case 'focusPaneUp':
              focusPaneInDirectionRef.current?.('up')
              return
            case 'focusPaneDown':
              focusPaneInDirectionRef.current?.('down')
              return
            case 'splitPaneRight':
              splitActivePaneRef.current?.('row', 'after')
              return
            case 'splitPaneDown':
              splitActivePaneRef.current?.('col', 'after')
              return
            case 'splitPaneLeft':
              splitActivePaneRef.current?.('row', 'before')
              return
            case 'splitPaneUp':
              splitActivePaneRef.current?.('col', 'before')
              return
          }
        }
      }
      // Below: shortcuts NOT in the rebindable set. Ctrl+Shift+T (re-
      // open last archived) and Ctrl+1..9 (jump to tab N) stay
      // hardcoded - rebinding them individually isn't worth a UI.
      if ((e.key === 't' || e.key === 'T') && e.shiftKey) {
        e.preventDefault()
        const sorted = [...archivedSessions].sort(
          (a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
        )
        const entry = sorted[0]
        if (!entry) {
           
          console.info('[glyph shortcut] Ctrl+Shift+T → no archive to restore')
          return
        }
         
        console.info('[glyph shortcut] Ctrl+Shift+T → reopening', {
          uid: entry.uid,
          title: entry.title,
        })
        sessionCounter.current += 1
        const fresh: Session = {
          ...newSession(sessionCounter.current),
          title: entry.title,
          claudeSessionId: entry.claudeSessionId,
          messages: entry.messages.map((m) => ({ ...m, pending: false })),
          totalCost: entry.totalCost,
          totalTokens: entry.totalTokens,
          model: entry.model,
          selectedModel: entry.selectedModel,
          permissionMode: entry.permissionMode,
          effort: entry.effort,
          color: entry.color,
          goal: entry.goal,
          addedDirs: entry.addedDirs,
          slashCommands: entry.slashCommands,
          skills: entry.skills,
          agents: entry.agents,
          plugins: entry.plugins,
          mcpServers: entry.mcpServers,
        }
        setSessions((prev) => [...prev, fresh])
        setActiveUid(fresh.uid)
        setArchivedSessions((arch) => arch.filter((a) => a.uid !== entry.uid))
        return
      }
      // Note: Ctrl+W, Ctrl+Tab/Shift+Tab, Ctrl+K, Ctrl+P, Ctrl+, are now
      // routed through the chord-dispatch block at the top of this
      // handler (PR-3.5 editable keybindings). Their hardcoded
      // branches were removed; only Ctrl+Shift+T and Ctrl+1..9 stay
      // hardcoded because they are not in the rebindable set.
      // Ctrl+1..9 → jump to tab N. Convention: Ctrl+1 picks the FIRST
      // tab in array order (visually rightmost in RTL - matches the
      // reading-direction-first convention in browser tab strips).
      // Ctrl+9 is special: many browsers map it to "last tab" rather
      // than tab 9 specifically. We follow that pattern.
      if (/^[1-9]$/.test(e.key) && !e.shiftKey) {
        e.preventDefault()
        const n = parseInt(e.key, 10)
        // Step 3b fix: index into tabSessions (primaries only) so Ctrl+N
        // picks the Nth *tab* visible in the strip, not the Nth raw
        // session including secondaries inside split tabs.
        const targetIdx = n === 9
          ? tabSessions.length - 1
          : Math.min(n - 1, tabSessions.length - 1)
        if (tabSessions[targetIdx]) {
           
          console.info('[glyph shortcut] Ctrl+' + n + ' → jump', { targetIdx })
          setActiveUid(tabSessions[targetIdx].uid)
        }
        return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    sessions,
    activeUid,
    active,
    handleNewSession,
    archivedSessions,
    rightSidebarOpen,
    // Stale-closure fix: chord lookup reads the live keybindings, the
    // find branch reads findOpen, and the tab-jump branch indexes into
    // tabSessions. All three would silently use a stale snapshot if
    // omitted (rebound chord ignored, Ctrl+F path wrong, Ctrl+N picks
    // the wrong tab after the strip changes).
    findOpen,
    glyphSettings.keybindings,
    tabSessions,
  ])

  // Native handlers for slash commands. The composer calls this BEFORE sending
  // the prompt to claude - returning `true` means "I handled it locally, don't
  // forward to the model." `false` falls through to the normal send path so
  // claude/CLI can interpret the command itself (works for user-installed
  // skills, plugin commands, etc.).
  //
  // We only implement commands that have a real Glyph-native effect today.
  // Interactive REPL-only commands (/init, /compact, /review, /agents...) get
  // their integration alongside the PTY view in v0.3.
  // Adds a system notice bubble to the active session's chat. Used by the
  // dispatcher to confirm a local action OR explain why a command can't be
  // forwarded to claude.
  const addNotice = useCallback(
    (sessionUid: string, text: string) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid !== sessionUid
            ? s
            : {
                ...s,
                messages: [
                  ...s.messages,
                  {
                    id: crypto.randomUUID(),
                    role: 'notice' as Role,
                    text,
                  },
                ],
              }
        )
      )
    },
    []
  )

  // Forward-reference to fireSend (declared further down). handleSlashAction
  // needs to call fireSend for chat-prompt commands (/recap, /insights, etc.)
  // but `const fireSend` is below this point in the file, so adding it to
  // useCallback's deps would put it in the temporal dead zone at definition
  // time. The ref is mutated on every render after fireSend exists, and
  // callbacks read .current at invocation time - stable identity, fresh value.
  const fireSendRef = useRef<
    | ((target: Session, text: string, attachments: Attachment[]) => Promise<void>)
    | null
  >(null)

  const handleSlashAction = useCallback(
    (command: string, args: string = ''): boolean => {
      const cmd = command.toLowerCase()
      switch (cmd) {
        case 'voice': {
          // Voice polish: route /voice through the same window-event the
          // global hotkey uses, so palette + hotkey + mic-button all
          // end up in one place (the Composer's toggle handler).
          // Step 5b: target the focused pane's Composer only so
          // multi-pane tabs don't trip the Web Speech API's
          // single-recognizer constraint.
          console.info('[glyph voice] /voice dispatched', { sessionUid: activeUid })
          window.dispatchEvent(
            new CustomEvent('glyph:toggle-voice', {
              detail: { sessionUid: activeUid },
            }),
          )
          return true
        }
        case 'clear':
        case 'new':
        case 'reset': {
          // Reset the active tab in place: archive transcript, drop the claude
          // session ID so the next message starts a fresh conversation, but
          // keep workspace / model / permission / effort settings. Mirrors
          // claude's own `/clear` semantics minus the resume-picker labelling.
          if (!active) return true
          if (active.isStreaming) {
            invoke('cancel_session', { sessionUid: active.uid }).catch(() => {
              // best-effort; clearing local state below is what the user sees
            })
          }
          setSessions((prev) =>
            prev.map((s) =>
              s.uid !== active.uid
                ? s
                : {
                    ...s,
                    messages: [],
                    claudeSessionId: null,
                    totalCost: 0,
                    totalTokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
                    error: null,
                    streamStartedAt: null,
                    liveTokens: null,
                    queue: [],
                    isStreaming: false,
                  }
            )
          )
          return true
        }
        case 'usage':
        case 'cost':
        case 'stats': {
          // All three are documented aliases per claude's command reference.
          setAccountModalOpen(true)
          return true
        }
        case 'help': {
          if (!active) return true
          addNotice(
            active.uid,
            [
              'Glyph cheat sheet',
              '',
              'Type / to open the command palette. ↑/↓ to navigate, Enter or Tab to select (palette closes), Enter again to send. Esc dismisses the palette.',
              '',
              'Composer keys',
              '  Enter           - send (when palette is closed)',
              '  Shift+Enter     - newline',
              '  Ctrl/Cmd+Enter  - interrupt-and-send while streaming',
              '',
              'Voice (🎤 next to attach)',
              '  Click to start, again to stop. ~2s of silence auto-sends. Right-click toggles HE/EN.',
              '',
              'Common Glyph commands handled locally',
              '  /clear, /reset, /new       - reset this tab',
              '  /usage, /cost, /stats      - open the Account & Usage modal',
              '  /help                      - this notice',
              '  /exit, /quit               - close the active tab',
              '  /copy                      - copy the last assistant response',
              '  /agents, /skills           - list available agents / skills',
              '',
              'For the full slash-command reference (descriptions inline), open the palette with /. Built-in interactive commands (/init, /compact, /diff, /rewind, etc.) require the Raw CLI view, coming in v0.3.',
            ].join('\n')
          )
          return true
        }
        case 'exit':
        case 'quit': {
          if (!active) return true
          handleCloseSessionRef.current?.(active.uid)
          return true
        }
        case 'copy': {
          if (!active) return true
          const lastAssistant = [...active.messages]
            .reverse()
            .find((m) => m.role === 'assistant' && m.text.trim().length > 0)
          if (!lastAssistant) {
            addNotice(active.uid, 'No assistant response to copy yet.')
            return true
          }
          navigator.clipboard
            .writeText(lastAssistant.text)
            .then(() => addNotice(active.uid, 'Copied last response to clipboard.'))
            .catch((e) =>
              addNotice(active.uid, `Copy failed: ${String(e)}`)
            )
          return true
        }
        case 'agents': {
          // /agents now opens the full AgentsEditorModal - list user
          // agents, show plugin/built-in agents read-only, button to
          // create new. Matches the CLI's tabbed /agents UI more closely
          // than the old list-as-notice. /agents-editor is kept as a
          // discoverable alias that does the same thing.
          if (!active) return true
           
          console.info('[glyph agents] case agents HIT - opening modal')
          ;(async () => {
            try {
              if (claudeHome == null) {
                const home = await invoke<string>('glyph_claude_home')
                setClaudeHome(home)
              }
              setAgentsEditorOpen(true)
            } catch (e) {
               
              console.error('[glyph agents] glyph_claude_home failed:', e)
              addNotice(active.uid, i18n.t('chrome:notices.agentsHomeNotFound', { error: String(e) }))
            }
          })()
          return true
        }
        case 'skills': {
          // Open the SkillsEditorModal - same affordance as /agents does
          // for the agent inventory. Mirrors the Phase 2.5 pattern where
          // filesystem-backed config gets its own native Glyph editor
          // instead of a notice-list. Falls back to the bare list when
          // ~/.claude/ can't be resolved (e.g. claude not yet installed).
          if (!active) return true
           
          console.info('[glyph skills] case skills HIT - opening modal')
          const sessionUid = active.uid
          ;(async () => {
            try {
              if (claudeHome == null) {
                const home = await invoke<string>('glyph_claude_home')
                setClaudeHome(home)
              }
              setSkillsEditorOpen(true)
            } catch (e) {
               
              console.error('[glyph skills] glyph_claude_home failed:', e)
              const lines: string[] = ['Installed skills (modal unavailable):']
              if (globalInventory.skills.length === 0) {
                lines.push('  (none - skill list is empty until first claude run)')
              } else {
                for (const s of globalInventory.skills) {
                  lines.push(`  /${s}`)
                }
              }
              lines.push('')
              lines.push(
                'Type / to filter the palette by name; pick one and Enter to insert into the prompt.'
              )
              addNotice(sessionUid, lines.join('\n'))
            }
          })()
          return true
        }
        case 'bg':
        case 'background': {
          // Glyph runs every session in the background as a matter of
          // course: switching tabs while a turn is streaming doesn't
          // pause it, and a completed turn fires the chime + the unread
          // dot + a desktop notification. The CLI's /bg "detach to
          // agent view" pattern doesn't map 1:1 (Glyph already IS that
          // surface), so the most honest response is a notice that
          // teaches the equivalents instead of pretending to do
          // something extra. If the user wants silence on a particular
          // tab while it works, that's the right-click mute toggle.
          if (!active) return true
           
          console.info('[glyph bg] case bg HIT - posting auto-backgrounding notice', {
            isStreaming: active.isStreaming,
          })
          addNotice(
            active.uid,
            i18n.t('chrome:notices2.backgroundExplainer', {
              statusLine: active.isStreaming
                ? i18n.t('chrome:notices2.backgroundStatusStreaming')
                : i18n.t('chrome:notices2.backgroundStatusIdle'),
            })
          )
          return true
        }
        case 'theme': {
          // Pattern A inline picker (Glyph-native equivalent of the CLI's
          // /theme + /color). Persists to glyph-settings.json via
          // updateGlyphSettings; the .dark class on <html> drives every
          // existing Tailwind colour utility through CSS variable overrides
          // in index.css.
           
          console.info('[glyph theme] case theme HIT - opening picker')
          setThemePickerOpen(true)
          return true
        }
        case 'keybindings': {
          // Pattern A read-only modal. Glyph-native equivalent of the CLI's
          // /keybindings - documents the keys Glyph itself listens for.
          // Editing/remapping is intentionally deferred until a user asks
          // for it; the static reference covers the discovery use case.
           
          console.info('[glyph keybindings] case keybindings HIT - opening modal')
          setKeybindingsModalOpen(true)
          return true
        }
        case 'statusline': {
          // Pattern A modal with checkboxes. Glyph-native equivalent of the
          // CLI's /statusline - the CLI edits a shell-prompt-style format
          // string for its terminal renderer, which is meaningless in a
          // WebView; the Glyph-side question is "which status-bar segments
          // do you want visible." Changes write through GlyphSettings and
          // persist on toggle.
           
          console.info('[glyph statusline] case statusline HIT - opening modal')
          setStatuslineModalOpen(true)
          return true
        }
        case 'rename': {
          // Pattern A: open SessionRenameModal seeded with the active tab's
          // current title. Frontend-only - session.title is what the
          // TabStrip and tab-overflow menus display, not anything claude
          // sees. The CLI's /rename labels its session log; Glyph's session
          // IDs are stable, so renaming is purely a UX nicety.
          if (!active) return true
           
          console.info('[glyph rename] case rename HIT', { current: active.title })
          setRenameModalOpen(true)
          return true
        }
        case 'goal': {
          // Pattern A modal that edits session.goal. The goal string is
          // prepended as "[Active session goal]: <text>\n\n" to every
          // outgoing prompt in fireSend, so the model sees the standing
          // objective on every turn even in long sessions where the
          // original intent might otherwise fall out of context.
          if (!active) return true
           
          console.info('[glyph goal] case goal HIT', { current: active.goal })
          setGoalModalOpen(true)
          return true
        }
        case 'context': {
          // Pattern C inline notice with the active session's usage facts.
          // No backend call - every datum is already in session state. The
          // CLI's /context renders a 'grid' visualisation; in Glyph the
          // status bar already tracks live totals, so this just dumps a
          // structured snapshot the user can copy into a bug report.
          if (!active) return true
           
          console.info('[glyph context] case context HIT', {
            messages: active.messages.length,
            totalTokens: active.totalTokens,
            totalCost: active.totalCost,
          })
          const t = active.totalTokens
          const total = t.input + t.output + t.cacheRead + t.cacheCreation
          const durationMs = active.streamStartedAt
            ? Date.now() - active.streamStartedAt
            : null
          const durationLabel = durationMs == null
            ? '-'
            : durationMs < 60_000
            ? i18n.t('chrome:notices2.contextDurationSeconds', { n: Math.round(durationMs / 1000) })
            : i18n.t('chrome:notices2.contextDurationMinutes', { n: Math.round(durationMs / 60_000) })
          const modeValue = active.isStreaming
            ? i18n.t('chrome:notices2.contextModeStreaming')
            : active.claudeSessionId
            ? i18n.t('chrome:notices2.contextModeSession', { id: active.claudeSessionId.slice(0, 8) })
            : i18n.t('chrome:notices2.contextModeIdle')
          addNotice(
            active.uid,
            [
              i18n.t('chrome:notices2.contextHeader', { title: active.title }),
              ``,
              i18n.t('chrome:notices2.contextMessages', { count: active.messages.length }),
              i18n.t('chrome:notices2.contextTokens', { tokens: formatTokens(total), tokensFull: formatHebrewNumber(total) }),
              i18n.t('chrome:notices2.contextInput', { tokens: formatTokens(t.input) }),
              i18n.t('chrome:notices2.contextOutput', { tokens: formatTokens(t.output) }),
              i18n.t('chrome:notices2.contextCacheRead', { tokens: formatTokens(t.cacheRead) }),
              i18n.t('chrome:notices2.contextCacheWrite', { tokens: formatTokens(t.cacheCreation) }),
              i18n.t('chrome:notices2.contextCost', { cost: active.totalCost.toFixed(4) }),
              i18n.t('chrome:notices2.contextModel', { model: active.model }),
              i18n.t('chrome:notices2.contextMode', { value: modeValue }),
              i18n.t('chrome:notices2.contextPerm', { mode: active.permissionMode }),
              active.effort ? i18n.t('chrome:notices2.contextEffort', { effort: active.effort }) : null,
              active.selectedAgent
                ? i18n.t('chrome:notices2.contextAgent', { name: active.selectedAgent }) +
                  (active.agentPinned ? i18n.t('chrome:notices2.contextAgentPinned') : '')
                : null,
              durationMs ? i18n.t('chrome:notices2.contextDuration', { label: durationLabel }) : null,
            ]
              .filter((line): line is string => line !== null)
              .join('\n')
          )
          return true
        }
        case 'recap':
        case 'insights':
        case 'compact': {
          // Chat-prompt backend: compose a short framing prompt, route
          // through fireSend so the response streams into the chat like
          // any other turn. Claude continues the active session via
          // --resume (handled inside start_session when claudeSessionId
          // is set), so the response has the full conversation in
          // context - exactly what /recap, /insights, /compact need.
          if (!active) return true
          if (active.isStreaming) {
            addNotice(active.uid, i18n.t('chrome:notices.cmdStillStreaming', { cmd }))
            return true
          }
          if (active.messages.length === 0) {
            addNotice(active.uid, i18n.t('chrome:notices.cmdNoConversationYet', { cmd }))
            return true
          }
          // Localized framing prompts. We pick the Hebrew variant when
          // the UI is Hebrew so claude responds in Hebrew, English
          // variant otherwise. Both ask for the same content; only the
          // language instruction differs.
          const heUi = i18n.language === 'he'
          const promptByCmd: Record<string, string> = {
            recap: heUi ? i18n.t('modals:prompts.recapHe') : i18n.t('modals:prompts.recap'),
            insights: heUi ? i18n.t('modals:prompts.insightsHe') : i18n.t('modals:prompts.insights'),
            compact: heUi ? i18n.t('modals:prompts.compactHe') : i18n.t('modals:prompts.compact'),
          }
          const prompt = promptByCmd[cmd]
           
          console.info(`[glyph ${cmd}] case ${cmd} HIT - dispatching via fireSend`, { promptLen: prompt.length })
          const send = fireSendRef.current
          if (!send) {
             
            console.error(`[glyph ${cmd}] fireSendRef not initialised - bailing`)
            addNotice(active.uid, i18n.t('chrome:notices.cmdFireSendUnavailable', { cmd }))
            return true
          }
          void send(active, prompt, [])
          return true
        }
        case 'review':
        case 'security-review': {
          // Hybrid chat-prompt + system-call: read the workspace's git
          // diff first, then send it to claude with a review framing.
          // Without the diff body, claude has no code to review in this
          // single-turn context. The diff is embedded as a fenced block
          // inside the user message so the response references concrete
          // lines instead of asking for the diff again.
          if (!active) return true
          if (active.isStreaming) {
            addNotice(active.uid, i18n.t('chrome:notices.cmdStillStreaming', { cmd }))
            return true
          }
          if (!cwd) {
            addNotice(active.uid, i18n.t('chrome:notices.cmdNeedsWorkspace', { cmd }))
            return true
          }
           
          console.info(`[glyph ${cmd}] case ${cmd} HIT`, { cwd, args })
          const sessionUid = active.uid
          const targetSession = active
          ;(async () => {
            try {
               
              console.info(`[glyph backend] invoke glyph_git_diff (for /${cmd})`, { cwd, args })
              const result = await invoke<{
                stdout: string
                stderr: string
                exit_code: number
                command: string
              }>('glyph_git_diff', { cwd, args })
               
              console.info(`[glyph backend] glyph_git_diff result (for /${cmd})`, {
                stdout_len: result.stdout.length,
                exit_code: result.exit_code,
              })
              if (result.exit_code !== 0) {
                addNotice(
                  sessionUid,
                  i18n.t('chrome:notices2.reviewDiffFailed', {
                    cmd,
                    exit: result.exit_code,
                    stderr: result.stderr.trim() || 'no stderr',
                  })
                )
                return
              }
              if (!result.stdout.trim()) {
                addNotice(sessionUid, i18n.t('chrome:notices.cmdGitDiffEmpty', { cmd }))
                return
              }
              const heUi = i18n.language === 'he'
              const framing =
                cmd === 'review'
                  ? heUi ? i18n.t('modals:prompts.reviewCodeHe') : i18n.t('modals:prompts.reviewCode')
                  : heUi ? i18n.t('modals:prompts.reviewSecurityHe') : i18n.t('modals:prompts.reviewSecurity')
              const fullPrompt = [
                framing,
                '',
                `\`\`\`diff`,
                result.stdout.trim(),
                `\`\`\``,
              ].join('\n')
              const send = fireSendRef.current
              if (!send) {
                 
                console.error(`[glyph ${cmd}] fireSendRef not initialised`)
                addNotice(sessionUid, i18n.t('chrome:notices.cmdFireSendUnavailableShort', { cmd }))
                return
              }
               
              console.info(`[glyph ${cmd}] dispatching review via fireSend`, { diffLen: result.stdout.length, framingLen: framing.length })
              void send(targetSession, fullPrompt, [])
            } catch (e) {
               
              console.error(`[glyph ${cmd}] failed:`, e)
              addNotice(sessionUid, i18n.t('chrome:notices.cmdFailed', { cmd, error: String(e) }))
            }
          })()
          return true
        }
        case 'upgrade':
        case 'privacy-settings':
        case 'desktop':
        case 'mobile':
        case 'chrome':
        case 'radio':
        case 'stickers':
        case 'passes': {
          // External-shortcut commands all share the same shape: look the
          // command up in EXTERNAL_SHORTCUTS, hand the URL to Rust's
          // glyph_open_url which fires the platform's default browser. The
          // single switch group keeps the dispatcher compact; per-command
          // behaviour lives in the table.
          if (!active) return true
          const entry = EXTERNAL_SHORTCUTS[cmd]
          // entry.labelKey is a dynamic string (one of chrome:externalShortcuts.*)
          // so we cast through the looser overload to satisfy the literal-
          // union type i18next derives from HeResources.
          const entryLabel = entry ? (i18n.t as (k: string) => string)(entry.labelKey) : ''

          console.info('[glyph external] case external HIT', { cmd, url: entry?.url, label: entryLabel })
          if (!entry) {
            // Defensive - shouldn't fire because the switch case names
            // match the table keys, but if a typo ever slips through, the
            // user sees something more actionable than silent failure.
            addNotice(active.uid, i18n.t('chrome:notices.cmdNotInShortcuts', { cmd }))
            return true
          }
          if (!entry.url) {
            addNotice(
              active.uid,
              i18n.t('chrome:notices2.externalNotLinked', { cmd, label: entryLabel })
            )
            return true
          }
          const sessionUid = active.uid
          ;(async () => {
            try {

              console.info('[glyph backend] invoke glyph_open_url', { url: entry.url })
              await invoke('glyph_open_url', { url: entry.url })

              console.info('[glyph backend] glyph_open_url ok', { url: entry.url })
              addNotice(sessionUid, i18n.t('chrome:notices.openedInBrowser', { label: entryLabel, url: entry.url }))
            } catch (e) {
               
              console.error('[glyph external] glyph_open_url failed:', e)
              addNotice(sessionUid, i18n.t('chrome:notices.cmdFailed', { cmd, error: String(e) }))
            }
          })()
          return true
        }
        case 'login':
        case 'rewind':
        case 'remote-control': {
          // Genuinely TTY-interactive - they prompt the user step-by-step
          // (OAuth code paste for /login; checkpoint picker for /rewind;
          // session-link presentation for /remote-control) and don't work
          // in --print mode. We spawn the real claude CLI inside a
          // TransientPtyModal so the user gets a terminal for the duration
          // of the command and the modal auto-closes on exit.
          //
          // /remote-control is the newer one: it dispatches the active
          // session to claude's agent-view layer so other claude clients
          // (mobile, desktop, `claude attach <id>` on another machine) can
          // attach. The CLI prints the session ID + attach instructions
          // when /remote-control runs. The user closes the modal manually
          // once they've copied what they need; the session keeps running
          // in the original chat tab regardless because the PTY is a
          // separate process from Glyph's `--print` stream.
          //
          // No --print, no --output-format. The PTY is the UI.
          if (!active) return true
           
          console.info(`[glyph ${cmd}] case ${cmd} HIT - opening transient PTY`)
          const title =
            cmd === 'login'
              ? i18n.t('modals:pty.loginTitle')
              : cmd === 'rewind'
              ? i18n.t('modals:pty.rewindTitle')
              : i18n.t('modals:pty.remoteTitle')
          const successMsg =
            cmd === 'login'
              ? i18n.t('modals:pty.loginSuccess')
              : cmd === 'rewind'
              ? i18n.t('modals:pty.rewindSuccess')
              : i18n.t('modals:pty.remoteSuccess')
          setTransientPty({
            title,
            command: 'claude',
            args: [`/${cmd}`],
            onSuccess: () => {
               
              console.info(`[glyph ${cmd}] transient PTY exited 0`)
              addNotice(active.uid, successMsg)
            },
          })
          return true
        }
        case 'config':
        case 'skills-editor':
        case 'plugin':
        case 'mcp':
        case 'agents-editor':
        case 'hooks': {
          // Filesystem-editor batch. Resolve ~/.claude/ once (cached
          // afterward), then dispatch per-command:
          //   /config        → open settings.json in FileViewerModal
          //   /skills-editor → open SkillsEditorModal listing skills/
          //   /plugin        → open PluginsModal
          //   /mcp           → read settings.json.mcpServers, push notice
          //   /agents-editor → deferred (storage location unverified)
          //   /hooks         → deferred (storage location unverified)
          if (!active) return true
           
          console.info(`[glyph ${cmd}] case ${cmd} HIT`)
          const sessionUid = active.uid
          const ensureHome = async (): Promise<string | null> => {
            if (claudeHome != null) return claudeHome || null
            try {
               
              console.info('[glyph backend] invoke glyph_claude_home')
              const home = await invoke<string>('glyph_claude_home')
               
              console.info('[glyph backend] glyph_claude_home result', { home })
              setClaudeHome(home)
              return home
            } catch (e) {
               
              console.error('[glyph backend] glyph_claude_home failed:', e)
              setClaudeHome('')
              addNotice(sessionUid, i18n.t('chrome:notices.cmdHomeNotFound', { cmd, error: String(e) }))
              return null
            }
          }
          ;(async () => {
            const home = await ensureHome()
            if (!home) return
            const sep = home.includes('\\') ? '\\' : '/'
            if (cmd === 'config') {
              const settingsPath = `${home}${sep}settings.json`
               
              console.info('[glyph config] opening settings.json in viewer', { path: settingsPath })
              setViewerState({ path: settingsPath, edit: true })
            } else if (cmd === 'skills-editor') {
              setSkillsEditorOpen(true)
            } else if (cmd === 'plugin') {
              setPluginsModalOpen(true)
            } else if (cmd === 'mcp') {
              // MCP servers in claude come from four sources per the
              // claude-code-settings schema (verified 2026-05-15 against
              // schemastore.org). settings.json itself does NOT have a
              // top-level mcpServers field - that was my earlier mistake.
              // Actual sources:
              //   1. Workspace `.mcp.json` - the actual server definitions.
              //   2. settings.json `enabledMcpjsonServers` - names from
              //      .mcp.json the user approved for this workspace.
              //   3. settings.json `disabledMcpjsonServers` - explicitly
              //      rejected names.
              //   4. settings.json `allowedMcpServers` / `pluginConfigs.<p>.mcpServers`
              //      - enterprise + per-plugin sources.
              const settingsPath = `${home}${sep}settings.json`
              const mcpJsonPath = cwd
                ? cwd.includes('\\')
                  ? `${cwd}\\.mcp.json`
                  : `${cwd}/.mcp.json`
                : null
              try {
                 
                console.info('[glyph backend] invoke read_file (for /mcp, settings)', { path: settingsPath })
                const raw = await invoke<string>('read_file', { path: settingsPath })
                const parsed = JSON.parse(raw) as {
                  enabledMcpjsonServers?: string[]
                  disabledMcpjsonServers?: string[]
                  allowedMcpServers?: Array<{ serverName?: string }>
                  pluginConfigs?: Record<string, { mcpServers?: Record<string, unknown> }>
                }
                const enabled = parsed.enabledMcpjsonServers ?? []
                const disabled = parsed.disabledMcpjsonServers ?? []
                const allowedEnterprise = (parsed.allowedMcpServers ?? [])
                  .map((s) => s.serverName)
                  .filter((s): s is string => !!s)
                const pluginScoped = parsed.pluginConfigs
                  ? Object.entries(parsed.pluginConfigs).flatMap(([plugin, cfg]) =>
                      Object.keys(cfg.mcpServers ?? {}).map((s) => `${plugin}:${s}`)
                    )
                  : []
                // Workspace .mcp.json - server definitions, optional.
                let workspaceMcp: Record<string, unknown> = {}
                if (mcpJsonPath) {
                  try {
                     
                    console.info('[glyph backend] invoke read_file (for /mcp, workspace)', { path: mcpJsonPath })
                    const wsRaw = await invoke<string>('read_file', { path: mcpJsonPath })
                    const wsParsed = JSON.parse(wsRaw) as { mcpServers?: Record<string, unknown> }
                    workspaceMcp = wsParsed.mcpServers ?? {}
                  } catch {
                    // .mcp.json absent is the common case - not an error.
                  }
                }
                const workspaceNames = Object.keys(workspaceMcp)
                 
                console.info('[glyph mcp] sources parsed', {
                  workspace: workspaceNames.length,
                  enabled: enabled.length,
                  disabled: disabled.length,
                  enterprise: allowedEnterprise.length,
                  pluginScoped: pluginScoped.length,
                })
                const total =
                  workspaceNames.length +
                  enabled.length +
                  disabled.length +
                  allowedEnterprise.length +
                  pluginScoped.length
                if (total === 0) {
                  addNotice(
                    sessionUid,
                    i18n.t('chrome:notices2.mcpEmpty', {
                      mcpJsonPath: mcpJsonPath ?? i18n.t('chrome:notices2.mcpEmptyNoWorkspace'),
                      settingsPath,
                    })
                  )
                } else {
                  const lines: string[] = [
                    i18n.t('chrome:notices2.mcpHeader', { count: total }),
                    '',
                  ]
                  if (workspaceNames.length) {
                    lines.push(i18n.t('chrome:notices2.mcpSectionWorkspace'))
                    workspaceNames.forEach((n) => lines.push(`  • ${n}`))
                    lines.push('')
                  }
                  if (enabled.length) {
                    lines.push(i18n.t('chrome:notices2.mcpSectionEnabled'))
                    enabled.forEach((n) => lines.push(`  • ${n}`))
                    lines.push('')
                  }
                  if (disabled.length) {
                    lines.push(i18n.t('chrome:notices2.mcpSectionDisabled'))
                    disabled.forEach((n) => lines.push(`  • ${n}`))
                    lines.push('')
                  }
                  if (allowedEnterprise.length) {
                    lines.push(i18n.t('chrome:notices2.mcpSectionEnterprise'))
                    allowedEnterprise.forEach((n) => lines.push(`  • ${n}`))
                    lines.push('')
                  }
                  if (pluginScoped.length) {
                    lines.push(i18n.t('chrome:notices2.mcpSectionPlugin'))
                    pluginScoped.forEach((n) => lines.push(`  • ${n}`))
                    lines.push('')
                  }
                  lines.push(i18n.t('chrome:notices2.mcpFooter'))
                  addNotice(sessionUid, lines.join('\n'))
                }
              } catch (e) {
                 
                console.error('[glyph mcp] read_file or parse failed:', e)
                addNotice(sessionUid, i18n.t('chrome:notices.mcpFailed', { error: String(e) }))
              }
            } else if (cmd === 'agents-editor') {
              // Path confirmed by Yoav 2026-05-15: ~/.claude/agents/ is
              // where claude stores user-defined agents. Open the modal
              // listing entries there.
              setAgentsEditorOpen(true)
            } else if (cmd === 'hooks') {
              // Hooks are a top-level `hooks` field in settings.json per
              // the canonical claude-code-settings schema (verified
              // 2026-05-15 via schemastore.org). HooksModal reads the
              // current settings.json, renders a read-only summary of
              // every configured event, and offers "edit raw JSON" to
              // open settings.json in FileViewerModal for changes.
              setHooksModalOpen(true)
            }
          })()
          return true
        }
        case 'branch': {
          // Pattern A modal that loads `git branch -a` on mount and lets
          // the user pick a branch to check out. The actual checkout is
          // dispatched via glyph_git_checkout (in the modal's onCheckout
          // callback wired below in the render) and the result rendered
          // as a Pattern B diff-style card so the user sees git's stdout
          // / stderr exactly as it appeared (especially the conflict
          // warnings that come on stderr even when the checkout succeeds).
          if (!active) return true
          if (!cwd) {
            addNotice(active.uid, i18n.t('chrome:notices.branchNeedsWorkspace'))
            return true
          }
           
          console.info('[glyph branch] case branch HIT - opening modal', { cwd })
          setBranchPickerOpen(true)
          return true
        }
        case 'resume': {
          // Option C (Glyph-native session archive). Opens the picker if
          // we have anything to show, else pushes a notice - the empty
          // state is unreachable from the picker UI itself so we surface
          // it as a chat notice to keep the affordance discoverable.
          //
          // Option A (read claude's native session files) remains pending -
          // see project_glyph_resume_pending memory.
          if (!active) return true
           
          console.info('[glyph resume] case resume HIT', { archivedCount: archivedSessions.length })
          if (archivedSessions.length === 0) {
            addNotice(active.uid, i18n.t('chrome:notices2.resumeEmpty'))
            return true
          }
          setResumePickerOpen(true)
          return true
        }
        case 'export': {
          // Pattern A → filesystem-backed: ask the user where to save via
          // Tauri's save dialog, then compose a markdown transcript of the
          // active session and write it via the existing write_file
          // command. Markdown chosen over JSON because users are more
          // likely to read it directly or share it; JSON export can come
          // later if anyone asks.
          if (!active) return true
          if (active.messages.length === 0) {
            addNotice(active.uid, i18n.t('chrome:notices.exportNothing'))
            return true
          }
          const safeTitle = (active.title || 'glyph-session')
            .replace(/[\\/:*?"<>|\s]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 60)
          const defaultName = `${safeTitle}-${new Date()
            .toISOString()
            .slice(0, 10)}.md`
           
          console.info('[glyph export] case export HIT', {
            messages: active.messages.length,
            defaultName,
          })
          const sessionSnapshot = active
          ;(async () => {
            try {
               
              console.info('[glyph export] opening save dialog')
              const chosen = await save({
                defaultPath: defaultName,
                filters: [{ name: 'Markdown', extensions: ['md'] }, { name: 'All', extensions: ['*'] }],
              })
               
              console.info('[glyph export] save dialog result', { chosen })
              if (!chosen) {
                // User cancelled. No notice - cancelling is not an error.
                return
              }
              const lines: string[] = []
              lines.push(`# ${sessionSnapshot.title}`)
              lines.push('')
              lines.push(`_Exported from Glyph on ${new Date().toISOString()}_`)
              if (sessionSnapshot.goal) {
                lines.push('')
                lines.push(`**Goal:** ${sessionSnapshot.goal}`)
              }
              lines.push('')
              lines.push(`- Model: \`${sessionSnapshot.model}\``)
              lines.push(`- Permission mode: \`${sessionSnapshot.permissionMode}\``)
              if (sessionSnapshot.effort) lines.push(`- Effort: \`${sessionSnapshot.effort}\``)
              if (sessionSnapshot.selectedAgent) lines.push(`- Agent: \`${sessionSnapshot.selectedAgent}\``)
              lines.push(`- Messages: ${sessionSnapshot.messages.length}`)
              lines.push(`- Cost so far: $${sessionSnapshot.totalCost.toFixed(4)}`)
              lines.push('')
              lines.push('---')
              lines.push('')
              for (const m of sessionSnapshot.messages) {
                const role =
                  m.role === 'user'
                    ? '## 👤 User'
                    : m.role === 'assistant'
                    ? '## 🤖 Claude'
                    : m.role === 'thinking'
                    ? '## 💭 Thinking'
                    : m.role === 'tool'
                    ? '## 🔧 Tool'
                    : m.role === 'diff'
                    ? '## 📋 Diff'
                    : m.role === 'shell'
                    ? '## $_ Shell'
                    : '## ℹ Notice'
                lines.push(role)
                lines.push('')
                if (m.role === 'diff' && m.diff) {
                  lines.push('```diff')
                  lines.push(m.diff.output)
                  lines.push('```')
                } else if (m.role === 'shell' && m.shell) {
                  lines.push('```sh')
                  lines.push(`$ ${m.shell.command}`)
                  if (m.shell.stdout) lines.push(m.shell.stdout)
                  if (m.shell.stderr) {
                    lines.push('--- stderr ---')
                    lines.push(m.shell.stderr)
                  }
                  lines.push(
                    `--- exit ${m.shell.exitCode}${
                      m.shell.timedOut ? ' (timed out)' : ''
                    } · ${m.shell.durationMs} ms ---`
                  )
                  lines.push('```')
                } else {
                  lines.push(m.text || '_(empty)_')
                }
                if (m.attachments && m.attachments.length > 0) {
                  lines.push('')
                  for (const a of m.attachments) {
                    lines.push(`> 📎 \`${a.name}\` (${a.kind}) - \`${a.path}\``)
                  }
                }
                lines.push('')
              }
              const md = lines.join('\n')
               
              console.info('[glyph backend] invoke write_file', { path: chosen, length: md.length })
              await invoke('write_file', { path: chosen, content: md })
               
              console.info('[glyph export] write_file ok')
              addNotice(sessionSnapshot.uid, i18n.t('chrome:notices.exportSaved', { path: chosen }))
            } catch (e) {
               
              console.error('[glyph export] failed:', e)
              addNotice(sessionSnapshot.uid, i18n.t('chrome:notices.exportFailed', { error: String(e) }))
            }
          })()
          return true
        }
        case 'add-dir': {
          // Pattern A → session-state mutation: open the OS folder picker,
          // append the chosen path to session.addedDirs, then surface it as
          // a notice. The next start_session invocation reads addedDirs
          // and passes one --add-dir flag per entry to claude.
          if (!active) return true
           
          console.info('[glyph add-dir] case add-dir HIT')
          const sessionUid = active.uid
          ;(async () => {
            try {
               
              console.info('[glyph add-dir] opening folder dialog')
              const chosen = await open({
                directory: true,
                multiple: false,
                title: i18n.t('chat:dialogs.pickAddDir'),
              })
               
              console.info('[glyph add-dir] dialog result', { chosen })
              if (!chosen || Array.isArray(chosen)) {
                return
              }
              setSessions((prev) =>
                prev.map((s) => {
                  if (s.uid !== sessionUid) return s
                  const existing = s.addedDirs ?? []
                  if (existing.includes(chosen)) return s
                  return { ...s, addedDirs: [...existing, chosen] }
                })
              )
              addNotice(
                sessionUid,
                i18n.t('chrome:notices2.addDirAdded', { path: chosen })
              )
            } catch (e) {
               
              console.error('[glyph add-dir] failed:', e)
              addNotice(sessionUid, i18n.t('chrome:notices.addDirFailed', { error: String(e) }))
            }
          })()
          return true
        }
        case 'diff': {
          // Pattern B reference: system-call backend (glyph_git_diff) +
          // result card (DiffBubble). Invoke Rust, await, push a 'diff'
          // message into the active session. Errors surface as a notice so
          // the chat never silently swallows a failure.
          if (!active) return true
          if (!cwd) {
            addNotice(active.uid, i18n.t('chrome:notices.diffNeedsWorkspace'))
            return true
          }
           
          console.info('[glyph diff] case diff HIT', { cwd, args })
          const sessionUid = active.uid
          ;(async () => {
            try {
               
              console.info('[glyph backend] invoke glyph_git_diff', { cwd, args })
              const result = await invoke<{
                stdout: string
                stderr: string
                exit_code: number
                command: string
              }>('glyph_git_diff', { cwd, args })
               
              console.info('[glyph backend] invoke glyph_git_diff result', {
                exit_code: result.exit_code,
                stdout_len: result.stdout.length,
                stderr_len: result.stderr.length,
              })
              setSessions((prev) =>
                prev.map((s) =>
                  s.uid !== sessionUid
                    ? s
                    : {
                        ...s,
                        messages: [
                          ...s.messages,
                          {
                            id: crypto.randomUUID(),
                            role: 'diff' as Role,
                            text: result.stdout,
                            diff: {
                              command: result.command,
                              output: result.stdout || result.stderr,
                              exitCode: result.exit_code,
                            },
                          },
                        ],
                      }
                )
              )
            } catch (e) {
               
              console.error('[glyph diff] glyph_git_diff failed:', e)
              addNotice(sessionUid, i18n.t('chrome:notices.diffFailed', { error: String(e) }))
            }
          })()
          return true
        }
        case 'focus': {
          // Glyph-native equivalent of the CLI's /focus: collapses the
          // sidebar (file tree) so the conversation is the only visible
          // surface. Re-invoking restores. Persists across the session
          // automatically via React state; survives restart if we ever wire
          // sidebarOpen into the persisted Glyph settings file (not yet).
          // toggleSidebar also resizes the OS window so the chat keeps the
          // same pixel width - see its definition near refreshSidebar.
          if (!active) return true
          toggleSidebar()
          return true
        }
        case 'fullscreen':
        case 'tui': {
          // Glyph-native equivalent of /tui [default|fullscreen]. Uses the
          // standard browser Fullscreen API (works in Tauri's WebView2 and
          // WebKit). Toggles unless the user passed an explicit value.
          if (!active) return true
          // We don't have access to the original args inside this switch
          // (the dispatcher passes only the command name) - treat as toggle.
          const isFullscreen = !!document.fullscreenElement
          if (isFullscreen) {
            document.exitFullscreen().catch(() => {
              /* user-gesture missing or already exited */
            })
          } else {
            document.documentElement.requestFullscreen().catch((err) => {
              addNotice(
                active.uid,
                `Couldn't enter fullscreen: ${String(err)}.\nTry pressing F11 instead.`
              )
            })
          }
          return true
        }
        case 'init': {
          // Pattern A inline modal - collects project metadata, then asks
          // claude (via glyph_oneshot_prompt) to generate CLAUDE.md and
          // writes it to the workspace. First reference implementation for
          // chat-prompt-backed commands per the Phase 2.5 unified-UI plan.
          if (!active) return true
          if (!cwd) {
            addNotice(
              active.uid,
              'Pick a workspace via the workspace button in the status bar before /init.'
            )
            return true
          }
          setInitModalOpen(true)
          return true
        }
        case 'memory': {
          // Open the workspace's CLAUDE.md in the existing file viewer/editor.
          // claude itself supports global (~/.claude/CLAUDE.md) + project +
          // auto-memory variants; we surface the project one because it's the
          // most commonly edited and the workspace path is already known.
          // Global / auto-memory editing remains accessible via the file tree.
          if (!active) return true
          if (!cwd) {
            addNotice(
              active.uid,
              'No workspace selected. Pick one via the workspace button in the status bar to use /memory.'
            )
            return true
          }
          // Trailing-slash safe path concat - cwd is OS-shaped (backslash on
          // Windows) and FileViewerModal hands the string straight to Rust's
          // `read_file` which uses std::path semantics.
          const sep = cwd.includes('\\') ? '\\' : '/'
          const claudeMdPath = cwd.endsWith(sep)
            ? `${cwd}CLAUDE.md`
            : `${cwd}${sep}CLAUDE.md`
          setViewerState({ path: claudeMdPath, edit: true })
          return true
        }
        case 'model': {
          setQuickPicker('model')
          return true
        }
        case 'effort': {
          setQuickPicker('effort')
          return true
        }
        case 'permissions':
        case 'allowed-tools': {
          setQuickPicker('permissions')
          return true
        }
      }
      // Agents aren't slash commands - claude expects them via `--agent <name>`
      // on spawn. When the user picks one from the palette we set it as the
      // session's per-turn agent (visible in the toolbar) instead of typing
      // it as a prompt. Case-sensitive match against the live inventory.
      if (active && globalInventory.agents.includes(command)) {
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== active.uid ? s : { ...s, selectedAgent: command }
          )
        )
        return true
      }
      // Skill + active agent combo is a known footgun: skills are typically
      // designed for the main claude session with full tools, while agents
      // restrict context/tools/model. Warn before sending so the user can
      // either drop the agent first or accept the likely degraded result.
      // We treat any palette item that ISN'T a built-in command and ISN'T an
      // agent as "skill-like" (covers user skills, plugin commands, MCP
      // entries - all of which expect main-session tooling). The check goes
      // against globalInventory.skills first, then falls back to the broader
      // "not built-in command, not agent" heuristic so plugin/MCP entries
      // also surface the warning.
      if (active?.selectedAgent) {
        const isSkillLike =
          globalInventory.skills.includes(command) ||
          (!COMMAND_DESCRIPTIONS[command] &&
            !globalInventory.agents.includes(command))
        if (isSkillLike) {
          const proceed = window.confirm(
            i18n.t('chat:agentSkillWarning', { agent: active.selectedAgent, command })
          )
          if (!proceed) {
            // User chose to drop the agent - clear it and don't send. They'll
            // re-pick the skill from a clean state.
            setSessions((prev) =>
              prev.map((s) =>
                s.uid !== active.uid
                  ? s
                  : { ...s, selectedAgent: null, agentPinned: false }
              )
            )
            return true
          }
          // proceed: fall through to text send with the agent still active
        }
      }
      // Built-in commands that genuinely require the interactive REPL.
      // claude --print rejects them with "isn't available in this environment"
      // - that reply is noisy and confusing. Intercept here and surface a
      // Glyph-side notice instead so the user knows the command is recognised
      // but parked until the Raw CLI view (Phase 2.2) lands.
      if (active && DEFERRED_INTERACTIVE_COMMANDS.has(cmd)) {
        addNotice(
          active.uid,
          `/${command} is an interactive Claude Code command - it can't run in --print mode (which is what Glyph uses today). Coming with the Raw CLI view in v0.3.\n\nIf you need it now, run "claude /${command}" directly in your terminal.`
        )
        return true
      }
      return false
    },
    // Depend on globalInventory as a whole rather than individual array refs
    // so a new init message (which always produces a new globalInventory
    // object) reliably busts the callback cache. cwd is included because
    // /memory needs the workspace path to resolve `<workspace>/CLAUDE.md`.
    // activeUid + archivedSessions.length + claudeHome + toggleSidebar were
    // closed over but absent — stale closures would have skipped /resume,
    // mis-routed /sidebar, and re-read a wiped claudeHome path.
    [
      active,
      activeUid,
      globalInventory,
      addNotice,
      cwd,
      archivedSessions.length,
      claudeHome,
      toggleSidebar,
    ]
  )

  // Wire the forward-ref so the keydown effect's 'clearChat' branch can
  // dispatch through to the current handleSlashAction closure.
  useEffect(() => {
    handleSlashActionRef.current = handleSlashAction
  })

  const handleCloseSession = useCallback(
    (uid: string) => {
      setSessions((prev) => {
        const closing = prev.find((s) => s.uid === uid)
        // Step 3b cascade: secondary panes whose parentTabId === uid go
        // away with their tab. The pane sessions are not archived (they
        // share the tab's conceptual conversation; only the tab session
        // itself shows up in /resume). Step 4 will refine archiving once
        // pane sessions earn their own first-class identity.
        const cascadeUids = new Set(
          prev
            .filter((s) => s.parentTabId === uid)
            .map((s) => s.uid),
        )
        if (cascadeUids.size > 0) {
           
          console.info('[panes close] cascade-closing pane sessions', {
            tabUid: uid,
            paneUids: [...cascadeUids],
          })
        }
        // Step 5a: any mid-stream claude subprocess in the closing set
        // gets an explicit cancel so it stops billing tokens the moment
        // the user closes its tab. Without this the process runs to
        // natural completion in the background — wasteful, and on the
        // council's Contrarian-flagged Windows lifecycle concerns it
        // means an orphaned process if Glyph itself exits mid-stream.
        const toCancel = [
          ...(closing && closing.isStreaming ? [closing.uid] : []),
          ...[...cascadeUids]
            .map((u) => prev.find((s) => s.uid === u))
            .filter((s): s is Session => !!s && s.isStreaming)
            .map((s) => s.uid),
        ]
        for (const u of toCancel) {
           
          console.info('[panes close] cancel mid-stream subprocess', { uid: u })
          invoke('cancel_session', { sessionUid: u }).catch((e) =>
             
            console.warn('[panes close] cancel_session failed', { uid: u, e }),
          )
        }
        // Archive the closed tab session if it had a real claude exchange -
        // we want /resume to surface it. Empty/never-used tabs (no
        // claudeSessionId, no messages) are dropped silently so the
        // archive stays meaningful instead of filling with stubs from
        // every accidental tab-open.
        if (closing && (closing.claudeSessionId || closing.messages.length > 0)) {
           
          console.info('[glyph resume] archiving closed session', {
            uid: closing.uid,
            claudeSessionId: closing.claudeSessionId,
            messages: closing.messages.length,
            title: closing.title,
          })
          const archivedEntry: Session = {
            ...closing,
            archivedAt: Date.now(),
          }
          setArchivedSessions((arch) => {
            // Drop any older archive entry for the same uid (can happen if
            // a resumed-and-closed-again cycle replays the same tab id).
            const filtered = arch.filter((a) => a.uid !== closing.uid)
            // Cap the archive so it can't grow unbounded - keep the 100
            // most recent entries (pinned items are immune via capArchive).
            return capArchive([archivedEntry, ...filtered])
          })
          // Cross-window sync: every other Glyph window gets a chance
          // to mirror this archive add so the session reappears in
          // their sidebars too. Idempotent - recipients dedupe by uid.
          broadcastArchiveAdd([archivedEntry])
        }
        const next = prev.filter(
          (s) => s.uid !== uid && !cascadeUids.has(s.uid),
        )
        if (next.length === 0) {
          // No tabs left - reset the counter so the auto-created replacement is
          // "שיחה 1" again instead of inheriting whatever number we were on.
          sessionCounter.current = 1
          const fresh = newSession(1)
          setActiveUid(fresh.uid)
          return [fresh]
        }
        if (uid === activeUid || cascadeUids.has(activeUid)) {
          // Switch to the last remaining *primary* (tab session) so we
          // don't focus an orphan. The tab-layouts GC effect will prune
          // the closed tab's override on the next render.
          const fallback =
            [...next].reverse().find((s) => !s.parentTabId) ?? next[next.length - 1]
          setActiveUid(fallback.uid)
        }
        return next
      })
    },
    [activeUid]
  )
  // Publish handleCloseSession into the forward-ref used by the keyboard
  // shortcut effect at the top of this component. Re-runs on every
  // render so the ref always points at the latest closure.
  // eslint-disable-next-line react-hooks/refs -- justified: latest-ref publish for the global keydown effect mounted once on first render; reading .current inside the keydown callback is the documented use of useRef.
  handleCloseSessionRef.current = handleCloseSession

  // Step 4a/5e: split whichever leaf is currently focused into two panes
  // in the given direction (row=side-by-side, col=top/bottom).
  // `position` controls which side the new pane lands on ('after' =
  // Split right/down — the default; 'before' = Split left/up). Recurses
  // into the layout tree so a leaf inside a depth-1 container can also
  // split — capped at MAX_LAYOUT_DEPTH (3). The new pane inherits cwd,
  // account, model, agent, permission mode, and effort from the source
  // pane (resolved 2026-05-19 with the user — every reference IDE does
  // this and forcing a re-pick on every split kills the tmux feeling).
  const splitActivePane = useCallback(
    (
      dir: 'row' | 'col',
      position: 'before' | 'after' = 'after',
      sourcePaneIdOverride?: PaneId,
    ) => {
      // Resolve which pane to split. If a caller passes
      // sourcePaneIdOverride (e.g. the tab-strip context menu, which
      // knows the target tab's primary uid directly), use that — works
      // even when the targeted tab isn't currently active. Otherwise
      // fall back to the focused pane (keyboard / workspace-pill menu).
      const sourcePaneId = sourcePaneIdOverride ?? activeUid
      const sourcePane = sessions.find((s) => s.uid === sourcePaneId)
      if (!sourcePane) return
      // Find the tab that owns this pane. For primaries (no parentTabId)
      // the tab id IS the pane uid; for secondaries it's the parentTabId.
      const tabId = sourcePane.parentTabId ?? sourcePane.uid
      const tab = tabs.find((t) => t.id === tabId)
      if (!tab) return

      sessionCounter.current += 1
      const newPane: Session = {
        ...newSession(sessionCounter.current),
        parentTabId: tab.id,
        workspaceCwd: sourcePane.workspaceCwd,
        accountId: sourcePane.accountId,
        selectedModel: sourcePane.selectedModel,
        selectedAgent: sourcePane.selectedAgent,
        agentPinned: sourcePane.agentPinned,
        permissionMode: sourcePane.permissionMode,
        effort: sourcePane.effort,
      }
      const containerId = `container-${tab.id}-${Date.now()}`
      const newLayout = splitLeafInLayout(
        tab.layout,
        sourcePaneId,
        { kind: 'leaf', paneId: newPane.uid },
        dir,
        containerId,
        position,
      )

      // Depth cap: reject if the resulting tree would exceed MAX_LAYOUT_DEPTH.
      // We never apply the split partially — if the cap rejects, no pane is
      // created and the menu's `enabled` flag should have already prevented
      // the user from picking it (defensive double-check).
      const depth = layoutDepth(newLayout)
      if (depth > MAX_LAYOUT_DEPTH) {
         
        console.info('[panes split] rejected — would exceed depth cap', {
          tabId: tab.id,
          attemptedDepth: depth,
          cap: MAX_LAYOUT_DEPTH,
        })
        return
      }

       
      console.info('[panes split] dispatch', {
        tabId: tab.id,
        sourcePaneId: sourcePane.uid,
        newPaneId: newPane.uid,
        dir,
        position,
        depth,
      })

      setSessions((prev) => [...prev, newPane])
      setTabLayouts((prev) => ({
        ...prev,
        [tab.id]: {
          layout: newLayout,
          activePaneId: newPane.uid,
          zoomedPaneId: prev[tab.id]?.zoomedPaneId ?? null,
        },
      }))
      setActiveUid(newPane.uid)
    },
    [tabs, activeUid, sessions],
  )

  // Step 4a/c: close a pane in the active tab, recursively. Three cases:
  //   • Layout collapses to nothing (closing the only leaf) — fall through
  //     to handleCloseSession so the tab itself closes + archives.
  //   • Layout collapses to a single leaf — drop the tabLayouts override
  //     (derivation falls back to default single-leaf). If the closing
  //     pane was the tab's primary, promote the survivor to primary.
  //   • Layout is still a container — update the override with the
  //     trimmed tree. Same promotion rules apply.
  // Promotion re-keys tabLayouts from the old primary's uid to the
  // survivor's uid because the tab's identity is its primary session.
  //
  // `targetPaneId` (step 4c) lets callers close a specific pane in the
  // active tab without first switching focus to it — used by the per-pane
  // header strip's × button. Defaults to activeUid for the menu /
  // Alt+W keyboard chord callers.
  const closeActivePane = useCallback((targetPaneId?: PaneId) => {
    if (!activeTab) return
    const closingPaneId = targetPaneId ?? activeUid
    // Step 5a: kill the claude subprocess immediately so it stops billing
    // and doesn't leak past the tab close. handleCloseSession does the
    // same cascade on the tab-close path; this one fires when a single
    // pane closes via the × button or Alt+W chord.
    const closingPane = sessions.find((s) => s.uid === closingPaneId)
    if (closingPane?.isStreaming) {
       
      console.info('[panes close] cancel mid-stream subprocess', {
        uid: closingPaneId,
      })
      invoke('cancel_session', { sessionUid: closingPaneId }).catch((e) =>
         
        console.warn('[panes close] cancel_session failed', {
          uid: closingPaneId,
          e,
        }),
      )
    }
    const newLayout = removeLeafFromLayout(activeTab.layout, closingPaneId)

    if (newLayout === null) {
      // No leaves left — the whole tab goes. handleCloseSession archives +
      // cascade-closes any secondaries (shouldn't be any since we just
      // removed the only leaf).
      handleCloseSession(activeTab.id)
      return
    }

    const survivorPaneId = firstLeafInLayout(newLayout)
    if (!survivorPaneId) {
      // Defensive — a non-null tree must contain at least one leaf.
       
      console.warn('[panes close] non-null layout with no leaves, cascading', {
        tabId: activeTab.id,
        closingPaneId,
        newLayout,
      })
      handleCloseSession(activeTab.id)
      return
    }
    const closingIsPrimary = closingPaneId === activeTab.id

     
    console.info('[panes close] dispatch', {
      tabId: activeTab.id,
      closedPaneId: closingPaneId,
      survivorPaneId,
      closingIsPrimary,
      newLayoutKind: newLayout.kind,
    })

    setSessions((prev) =>
      prev
        .filter((s) => s.uid !== closingPaneId)
        .map((s) =>
          closingIsPrimary && s.uid === survivorPaneId
            ? { ...s, parentTabId: undefined }
            : s,
        ),
    )

    if (newLayout.kind === 'leaf') {
      // Single leaf left — derivation handles it via the default single-
      // leaf layout. Drop the override entirely.
      setTabLayouts((prev) => {
        const next = { ...prev }
        delete next[activeTab.id]
        return next
      })
    } else if (closingIsPrimary) {
      // Container still there, but the tab id changed (old primary gone).
      // Re-key the override under the survivor's uid; the layout itself
      // references the survivor by its (unchanged) paneId so no further
      // tree edits needed.
      setTabLayouts((prev) => {
        const next = { ...prev }
        const carry = prev[activeTab.id]
        delete next[activeTab.id]
        next[survivorPaneId] = {
          layout: newLayout,
          activePaneId: survivorPaneId,
          zoomedPaneId: carry?.zoomedPaneId ?? null,
        }
        return next
      })
    } else {
      // Container still there, primary unchanged. Update the override in
      // place. Keep zoomedPaneId; clear it only if we just closed it.
      setTabLayouts((prev) => {
        const prevOverride = prev[activeTab.id]
        const prevZoom = prevOverride?.zoomedPaneId ?? null
        const zoomedPaneId = prevZoom === closingPaneId ? null : prevZoom
        return {
          ...prev,
          [activeTab.id]: {
            layout: newLayout,
            activePaneId: survivorPaneId,
            zoomedPaneId,
          },
        }
      })
    }
    setActiveUid(survivorPaneId)
  }, [activeTab, activeUid, sessions, handleCloseSession])

  // Step 4b: toggle the active tab's fullscreen-zoom on the focused pane.
  // No-op when the tab has no split (zoom is meaningless for a single
  // pane). When already zoomed, clears regardless of which pane is now
  // focused — so Alt+Z always reads as "exit zoom" while zoomed.
  const togglePaneZoom = useCallback(() => {
    if (!activeTab) return
    if (activeTab.layout.kind === 'leaf') {
       
      console.info('[panes zoom] no-op — tab has no split', {
        tabId: activeTab.id,
      })
      return
    }
    setTabLayouts((prev) => {
      const carry = prev[activeTab.id]
      if (!carry) return prev
      const currentlyZoomed = carry.zoomedPaneId !== null
      const nextZoom = currentlyZoomed ? null : activeUid
       
      console.info('[panes zoom] toggle', {
        tabId: activeTab.id,
        from: carry.zoomedPaneId,
        to: nextZoom,
      })
      return {
        ...prev,
        [activeTab.id]: { ...carry, zoomedPaneId: nextZoom },
      }
    })
  }, [activeTab, activeUid])

  // Step 4b: focus the pane "in direction" from the active pane (Alt+Arrow).
  // findPaneInDirection walks up the tree to find a matching-axis ancestor
  // with a sibling in the wanted step; bails to the rightmost / bottommost
  // leaf of the destination subtree so a sighted user lands where their eye
  // expects. Exits zoom on direction-change (tmux convention) so the user
  // can see the newly-focused pane.
  const focusPaneInDirection = useCallback(
    (dir: 'left' | 'right' | 'up' | 'down') => {
      if (!activeTab) return
      if (activeTab.layout.kind === 'leaf') return
      const target = findPaneInDirection(activeTab.layout, activeUid, dir)
      if (!target) {
         
        console.info('[panes focus] no pane in direction', {
          dir,
          from: activeUid,
        })
        return
      }
       
      console.info('[panes focus] direction', {
        dir,
        from: activeUid,
        to: target,
      })
      if (activeTab.zoomedPaneId !== null) {
        setTabLayouts((prev) => {
          const carry = prev[activeTab.id]
          if (!carry || carry.zoomedPaneId === null) return prev
          return {
            ...prev,
            [activeTab.id]: { ...carry, zoomedPaneId: null },
          }
        })
      }
      setActiveUid(target)
    },
    [activeTab, activeUid],
  )

  // Step 5d: publish the pane chord handlers into the forward-refs
  // declared near handleCloseSessionRef at the top of this component.
  // The central keyboard dispatcher (the big ctrl/alt useEffect above)
  // reads `xxxRef.current?.(...)` at call time so it always sees the
  // latest closure — which captures the latest activeTab / activeUid
  // / sessions via useCallback — without forcing the dispatcher to
  // remount on every layout change.
  //
  // Replaces the standalone Alt+* useEffect from 4b. Routing through
  // the rebindable system means users can change the chord set from
  // Settings; the editable-target guard for focus chords moved into
  // the central dispatcher.
  /* eslint-disable react-hooks/refs -- justified: latest-ref publish for the central keydown dispatcher mounted once on first render; reading .current inside the keydown callback is the documented use of useRef. */
  togglePaneZoomRef.current = togglePaneZoom
  closeActivePaneRef.current = closeActivePane
  focusPaneInDirectionRef.current = focusPaneInDirection
  splitActivePaneRef.current = splitActivePane
  /* eslint-enable react-hooks/refs */

  // Step 4a: capture the user's drag-resize into tabLayouts so it survives
  // a restart. ResizableLayout wires this onto each Group's
  // onLayoutChanged (fires once on pointer release). No-op when the
  // tabId no longer has an override (the tab collapsed back to a leaf
  // between drag end and this firing).
  const handleUpdateRatios = useCallback(
    (tabId: TabId, containerId: ContainerId, ratios: number[]) => {
      setTabLayouts((prev) => {
        const carry = prev[tabId]
        if (!carry) return prev
        const nextLayout = setContainerRatios(
          carry.layout,
          containerId,
          ratios,
        )
        if (nextLayout === carry.layout) return prev
        return {
          ...prev,
          [tabId]: { ...carry, layout: nextLayout },
        }
      })
    },
    [],
  )

  // Step 3b: right-click on a pane's workspace band opens this menu.
  // Items adapt to the current layout — Split is only enabled while the
  // depth cap allows it (single-leaf today); Close pane reads as
  // "Close split" when the tab already has a split because closing the
  // last pane collapses the tab, which matches the existing tab close.
  const openPaneActionsMenu = useCallback(
    (e: React.MouseEvent, paneId: PaneId) => {
      // Right-click on a pane focuses it too — feels expected and means
      // any subsequent action targets the pane the user pointed at, not
      // the previously-focused one.
      setActiveUid(paneId)
      const targetTab =
        tabs.find((t) => {
          if (t.id === paneId) return true
          if (t.layout.kind === 'container') {
            return t.layout.children.some(
              (c) => c.kind === 'leaf' && c.paneId === paneId,
            )
          }
          return false
        }) ?? null
      // Step 4a: split is allowed up to MAX_LAYOUT_DEPTH. canSplit
      // pre-checks the cap at the menu level so disabled items can
      // explain via a tooltip; splitActivePane re-checks defensively.
      const currentDepth = targetTab ? layoutDepth(targetTab.layout) : 0
      const canSplit = !!targetTab && currentDepth < MAX_LAYOUT_DEPTH
      const isOnlyPaneInTab = targetTab?.layout.kind === 'leaf'
      const items: ContextMenuItem[] = [
        {
          id: 'split-right',
          label: i18n.t('chrome:menus.splitRight'),
          enabled: canSplit,
          title: canSplit
            ? undefined
            : i18n.t('chrome:menus.splitDepthCapHint'),
          action: () => splitActivePane('row', 'after'),
        },
        {
          id: 'split-left',
          label: i18n.t('chrome:menus.splitLeft'),
          enabled: canSplit,
          title: canSplit
            ? undefined
            : i18n.t('chrome:menus.splitDepthCapHint'),
          action: () => splitActivePane('row', 'before'),
        },
        {
          id: 'split-down',
          label: i18n.t('chrome:menus.splitDown'),
          enabled: canSplit,
          title: canSplit
            ? undefined
            : i18n.t('chrome:menus.splitDepthCapHint'),
          action: () => splitActivePane('col', 'after'),
        },
        {
          id: 'split-up',
          label: i18n.t('chrome:menus.splitUp'),
          enabled: canSplit,
          title: canSplit
            ? undefined
            : i18n.t('chrome:menus.splitDepthCapHint'),
          action: () => splitActivePane('col', 'before'),
        },
        { kind: 'separator' },
        {
          id: 'close-pane',
          label: isOnlyPaneInTab
            ? i18n.t('chrome:menus.closeTab')
            : i18n.t('chrome:menus.closePane'),
          tone: 'danger',
          action: () => closeActivePane(),
        },
      ]
      openContextMenu(e, items, 'pane-actions')
    },
    [tabs, splitActivePane, closeActivePane, openContextMenu],
  )

  // Pop a session out into a new Glyph window (Option A - disjoint sessions
  // per window). The session is serialised, handed off via the Rust
  // PendingSessions registry, and removed from THIS window's state. The new
  // window picks it up on mount via glyph_take_pending_session.
  //
  // When the popped session was the only tab open, we backfill a fresh
  // empty session so the source window doesn't end up with zero tabs (which
  // would either close the window or render the empty-state UI). The user
  // who dragged a tab out into a new window almost certainly wants to keep
  // working in the source window too.
  //
  // `screenPos` (optional) positions the new window at the cursor drop site
  // when triggered by a drag gesture. Right-click invocations omit it and
  // Tauri/WindowManager places the window at its default location.
  // In-flight pop-out dedup. Keys are uids/sessionIds currently being
  // spawned out into a new window. Without this, a race between the
  // drag-out poll firing and the dragend fallback firing for the same
  // gesture would invoke `glyph_spawn_session_window` twice for the
  // same session and create two windows (one of the user's actual
  // bug reports). The guard is per-uid not global because nothing
  // stops the user from popping different sessions concurrently.
  // Entries are removed on completion (success OR failure).
  const popOutInFlightRef = useRef<Set<string>>(new Set())
  const popOutSession = useCallback(
    (target: Session, screenPos?: { x: number; y: number }) => {
      if (!target) return
      if (popOutInFlightRef.current.has(target.uid)) {
        console.warn('[glyph window] popOut already in flight — ignoring', {
          uid: target.uid,
        })
        return
      }
      popOutInFlightRef.current.add(target.uid)
      const payload = toPersistable(target)
      console.info('[glyph window] popOut spawning', {
        uid: target.uid,
        title: target.title,
        screenPos,
        wasLast: sessions.length <= 1,
      })
      ;(async () => {
        try {
          // Synchronous cache read — avoids a per-pop-out IPC await
          // that was eating into Rust's follow-loop window during fast
          // tear-offs. Cache is populated/refreshed by the resize
          // effect at the top of App.
          const size = cachedSourceInnerSize
          console.info('[glyph backend] invoke glyph_spawn_session_window', {
            hasPosition: !!screenPos,
            sourceSize: size,
          })
          const newLabel = await invoke<string>('glyph_spawn_session_window', {
            payload,
            position: screenPos ? [screenPos.x, screenPos.y] : null,
            size,
          })
          console.info('[glyph backend] glyph_spawn_session_window ok', { newLabel })
          // Spawn succeeded. Remove the popped session, and if that would
          // empty the window, backfill a fresh empty one so the source
          // window stays usable.
          const remaining = sessions.filter((s) => s.uid !== target.uid)
          if (remaining.length === 0) {
            const fresh = newSession(sessionCounter.current + 1)
            sessionCounter.current += 1
            console.info('[glyph window] popOut backfilled fresh tab', {
              poppedUid: target.uid,
              newUid: fresh.uid,
            })
            setSessions([fresh])
            setActiveUid(fresh.uid)
          } else {
            setSessions(remaining)
            // Focus shifts only if we popped the active tab. The newest
            // (rightmost in the RTL strip) is the natural next focus.
            if (target.uid === activeUid) {
              setActiveUid(remaining[remaining.length - 1].uid)
            }
          }
        } catch (e) {
          console.error('[glyph window] glyph_spawn_session_window failed:', e)
          if (active) {
            addNotice(active.uid, i18n.t('chrome:notices.popOutFailed', { error: String(e) }))
          }
        } finally {
          popOutInFlightRef.current.delete(target.uid)
        }
      })()
    },
    [active, activeUid, sessions, addNotice]
  )

  // ─── Right-sidebar archive handlers (M2) ─────────────────────────────
  // Open an archived session in a new tab. Per the council resolution in
  // the plan, "focus if already open" wins over "always new tab" - if an
  // active tab already represents this claudeSessionId, just activate it
  // and drop the duplicate archive entry. Otherwise restore the full
  // Session into a fresh tab (mirror of Ctrl+Shift+T reopen).
  // Actually create the open tab for an archived session under a
  // specific account. The `forceFreshClaudeSession` flag drops
  // claudeSessionId so the next claude turn starts under the new
  // credential (used when the user chose "start fresh" in the
  // cross-account prompt).
  const finalizeOpenArchived = useCallback(
    (entryUid: string, accountId: string | undefined, forceFreshClaudeSession: boolean) => {
      const entry = archivedSessions.find((s) => s.uid === entryUid)
      if (!entry) return
      sessionCounter.current += 1
      const fresh: Session = {
        ...newSession(sessionCounter.current),
        accountId: accountId ?? undefined,
        title: entry.title,
        claudeSessionId: forceFreshClaudeSession ? null : entry.claudeSessionId,
        messages: entry.messages.map((m) => ({ ...m, pending: false })),
        totalCost: entry.totalCost,
        totalTokens: entry.totalTokens,
        model: entry.model,
        selectedModel: entry.selectedModel,
        permissionMode: entry.permissionMode,
        effort: entry.effort,
        color: entry.color,
        goal: entry.goal,
        addedDirs: entry.addedDirs,
        slashCommands: entry.slashCommands,
        skills: entry.skills,
        agents: entry.agents,
        plugins: entry.plugins,
        mcpServers: entry.mcpServers,
        manuallyRenamed: entry.manuallyRenamed,
      }
      setSessions((prev) => [...prev, fresh])
      setActiveUid(fresh.uid)
      setArchivedSessions((arch) => arch.filter((a) => a.uid !== entryUid))
      broadcastArchiveRemove([entryUid])
    },
    [archivedSessions]
  )

  const handleOpenArchived = useCallback(
    (uid: string) => {
      const entry = archivedSessions.find((s) => s.uid === uid)
      if (!entry) {
        console.warn('[glyph sessions archive] open: uid not found', { uid })
        return
      }
      if (entry.claudeSessionId) {
        const openTab = sessions.find(
          (s) => s.claudeSessionId === entry.claudeSessionId
        )
        if (openTab) {
          console.info('[glyph sessions archive] focus existing tab', {
            uid,
            openTabUid: openTab.uid,
            claudeSessionId: entry.claudeSessionId,
          })
          setActiveUid(openTab.uid)
          setArchivedSessions((arch) => arch.filter((a) => a.uid !== uid))
          broadcastArchiveRemove([uid])
          return
        }
      }
      // PR4 chunk 5: cross-account resume prompt. If the archived
      // entry is bound to an account that exists AND differs from the
      // current window's account, ask the user how to proceed:
      //   * Switch to the archived's account + resume normally
      //     (claudeSessionId preserved -> claude --resume works)
      //   * Start fresh under the current window's account
      //     (drop claudeSessionId; chat history stays visible)
      //   * Cancel
      // If the archived account no longer exists (was removed) OR
      // matches the current window default, skip the prompt — just
      // open normally with the current account (newSession will pick
      // up __currentWindowAccountIdForNewSession).
      const archivedAcct = entry.accountId
      const archivedAcctValid =
        archivedAcct != null &&
        (accountsFile?.accounts.some((a) => a.id === archivedAcct) ?? false)
      const shouldPrompt =
        archivedAcctValid &&
        archivedAcct !== currentWindowAccountId
      if (shouldPrompt) {
        console.info('[glyph sessions archive] cross-account resume prompt', {
          uid,
          archivedAcct,
          currentAcct: currentWindowAccountId,
        })
        setCrossAccountResume({
          entryUid: uid,
          archivedAcctId: archivedAcct as string,
          currentAcctId: currentWindowAccountId,
        })
        return
      }
      console.info('[glyph sessions archive] open as new tab', {
        uid,
        title: entry.title,
        messages: entry.messages.length,
      })
      finalizeOpenArchived(uid, currentWindowAccountId ?? undefined, false)
    },
    [archivedSessions, sessions, accountsFile, currentWindowAccountId, finalizeOpenArchived]
  )

  // Create a NEW tab pre-configured like the archived session (color,
  // goal, model, permission, etc.) but with no message history. Mirror
  // of the tab-strip's "duplicate" menu action; the archive entry stays
  // in place so the user can also open it for real later.
  const duplicateArchivedAsTab = useCallback(
    (target: Session) => {
      sessionCounter.current += 1
      const dup: Session = {
        ...newSession(sessionCounter.current),
        title: `${target.title} (${i18n.t('chrome:menus.duplicateSuffix')})`,
        selectedModel: target.selectedModel,
        permissionMode: target.permissionMode,
        effort: target.effort,
        color: target.color,
        goal: target.goal,
        addedDirs: target.addedDirs,
        manuallyRenamed: true,
      }
      console.info('[glyph sessions archive] duplicate as new tab', {
        from: target.uid,
        to: dup.uid,
      })
      setSessions((prev) => [...prev, dup])
      setActiveUid(dup.uid)
    },
    []
  )

  // Spawn a separate Glyph window for an archived session. Unlike the
  // tab-strip popOutSession, archived popouts don't need the last-tab
  // guard (popping doesn't affect `sessions`), and we drop the archive
  // entry on success so the session doesn't appear in two places.
  // `screenPos` is supplied when the popout was triggered by a drag-
  // out gesture (so the new window appears under the cursor); right-
  // click menu uses null and accepts the OS-default position.
  const popOutArchived = useCallback(
    (target: Session, screenPos?: { x: number; y: number }) => {
      // Dedup: see popOutInFlightRef comment on popOutSession above.
      // Reusing the same set is safe because archive uids and tab
      // uids are both UUIDs from the same namespace.
      if (popOutInFlightRef.current.has(target.uid)) {
        console.warn('[glyph sessions archive] pop out already in flight — ignoring', {
          uid: target.uid,
        })
        return
      }
      popOutInFlightRef.current.add(target.uid)
      console.info('[glyph sessions archive] pop out', {
        uid: target.uid,
        title: target.title,
        screenPos,
      })
      ;(async () => {
        try {
          const payload = toPersistable(target)
          const size = cachedSourceInnerSize
          console.info(
            '[glyph backend] invoke glyph_spawn_session_window (archive)',
            { sourceSize: size }
          )
          const newLabel = await invoke<string>('glyph_spawn_session_window', {
            payload,
            position: screenPos ? [screenPos.x, screenPos.y] : null,
            size,
          })
          console.info('[glyph sessions archive] pop out ok', { newLabel })
          setArchivedSessions((arch) =>
            arch.filter((a) => a.uid !== target.uid)
          )
          broadcastArchiveRemove([target.uid])
        } catch (e) {
          console.error('[glyph sessions archive] pop out failed:', e)
        } finally {
          popOutInFlightRef.current.delete(target.uid)
        }
      })()
    },
    []
  )

  const deleteArchived = useCallback((uid: string) => {
    console.info('[glyph sessions archive] delete', { uid })
    setArchivedSessions((arch) => arch.filter((a) => a.uid !== uid))
    broadcastArchiveRemove([uid])
  }, [])

  // ─── Claude-native session listing (M3) ─────────────────────────────
  // claudeNativeSessions is the list returned by the Rust scan of
  // `~/.claude/projects/<encoded-cwd>/`. Refreshed when the right
  // sidebar opens or the scope toggle flips. showAllProjects starts
  // false on every launch (per the plan's "opt-in per session" rule)
  // - no persistence in glyphSettings.
  const [claudeNativeSessions, setClaudeNativeSessions] = useState<
    ClaudeProjectSessionMeta[]
  >([])
  const [claudeNativeLoading, setClaudeNativeLoading] = useState(false)
  const [claudeNativeError, setClaudeNativeError] = useState<string | null>(
    null
  )
  const [showAllProjects, setShowAllProjects] = useState(false)

  // Fetch native sessions when the user opens the sidebar (or toggles
  // scope, or switches workspace). Cancellable via the cancelled flag
  // so a rapid toggle doesn't race two fetches into the state setter.
  useEffect(() => {
    if (!rightSidebarOpen) return
    if (!showAllProjects && !cwd) return
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: opens the loading spinner and clears prior error before kicking off the claude-native session fetch via Tauri RPC; reset back in the async flow.
    setClaudeNativeLoading(true)
    setClaudeNativeError(null)
    console.info('[glyph sessions claude] fetch start', {
      scope: showAllProjects ? 'all' : 'current',
      cwd: showAllProjects ? null : cwd,
    })
    ;(async () => {
      try {
        const list = showAllProjects
          ? await invoke<ClaudeProjectSessionMeta[]>(
              'glyph_list_all_claude_project_sessions'
            )
          : await invoke<ClaudeProjectSessionMeta[]>(
              'glyph_list_claude_project_sessions',
              { projectCwd: cwd }
            )
        if (cancelled) return
        console.info('[glyph sessions claude] fetch ok', {
          count: list.length,
        })
        setClaudeNativeSessions(list)
      } catch (e) {
        if (cancelled) return
        const msg = String(e)
        console.error('[glyph sessions claude] fetch failed:', e)
        setClaudeNativeSessions([])
        setClaudeNativeError(msg)
      } finally {
        if (!cancelled) setClaudeNativeLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [rightSidebarOpen, showAllProjects, cwd])

  // Dedupe: if a Glyph archive entry has the same claudeSessionId as a
  // native entry, the Glyph one wins (it has full message history we
  // can hydrate, the native one we can only --resume into an empty
  // chat). The native row is dropped so the user doesn't see the same
  // conversation twice with conflicting affordances.
  const claudeNativeFiltered = useMemo(() => {
    const archivedClaudeIds = new Set(
      archivedSessions
        .map((a) => a.claudeSessionId)
        .filter((id): id is string => !!id)
    )
    const openClaudeIds = new Set(
      sessions
        .map((s) => s.claudeSessionId)
        .filter((id): id is string => !!id)
    )
    return claudeNativeSessions.filter(
      (m) =>
        !archivedClaudeIds.has(m.sessionId) && !openClaudeIds.has(m.sessionId)
    )
  }, [archivedSessions, sessions, claudeNativeSessions])

  // Click on a Claude-native row. Order of precedence:
  // 1. If an open tab already has this claudeSessionId, just focus it.
  // 2. If a Glyph archive entry has this claudeSessionId, open the
  //    archive entry (full message history > empty-tab-with-resume).
  // 3. Otherwise create a fresh tab with claudeSessionId pre-set and
  //    show the same "claude remembers, Glyph doesn't" notice the
  //    existing ResumePickerModal uses.
  const handleOpenClaudeNative = useCallback(
    (meta: ClaudeProjectSessionMeta) => {
      console.info('[glyph sessions claude] open native', {
        sessionId: meta.sessionId,
        title: meta.title,
      })
      const openTab = sessions.find(
        (s) => s.claudeSessionId === meta.sessionId
      )
      if (openTab) {
        console.info('[glyph sessions claude] focus existing tab', {
          sessionId: meta.sessionId,
          openTabUid: openTab.uid,
        })
        setActiveUid(openTab.uid)
        return
      }
      const archivedMatch = archivedSessions.find(
        (a) => a.claudeSessionId === meta.sessionId
      )
      if (archivedMatch) {
        console.info('[glyph sessions claude] dedupe → open Glyph archive', {
          sessionId: meta.sessionId,
          archivedUid: archivedMatch.uid,
        })
        handleOpenArchived(archivedMatch.uid)
        return
      }
      sessionCounter.current += 1
      const fresh: Session = {
        ...newSession(sessionCounter.current),
        title: meta.title || `claude ${meta.sessionId.slice(0, 8)}`,
        claudeSessionId: meta.sessionId,
        manuallyRenamed: true,
      }
      setSessions((prev) => [...prev, fresh])
      setActiveUid(fresh.uid)
      addNotice(
        fresh.uid,
        i18n.t('chrome:notices2.resumeClaudeNative', { shortId: meta.sessionId.slice(0, 8) })
      )
    },
    [sessions, archivedSessions, handleOpenArchived, addNotice]
  )

  // ─── Pin/star (M4) ───────────────────────────────────────────────────
  // Pin state lives in two places:
  // - Glyph archive entries carry `pinned: boolean` directly (persisted
  //   via the existing archivedSessions save path).
  // - Claude-native sessions can't carry state because we never write
  //   to ~/.claude/projects/; instead glyphSettings.claudePins keeps
  //   a sessionId -> { pinnedAt } map.
  // Both are surfaced in a single "מוצמדות" section at the top of the
  // rail, sorted by recency.
  const togglePinArchived = useCallback((uid: string) => {
    setArchivedSessions((arch) => {
      const next = arch.map((a) =>
        a.uid === uid ? { ...a, pinned: !a.pinned } : a
      )
      const target = next.find((a) => a.uid === uid)
      console.info('[glyph sessions archive] pin toggle', {
        uid,
        pinned: !!target?.pinned,
      })
      return next
    })
  }, [])

  const togglePinClaude = useCallback((sessionId: string) => {
    setGlyphSettings((prev) => {
      const pins = { ...(prev.claudePins ?? {}) }
      if (pins[sessionId]) {
        delete pins[sessionId]
        console.info('[glyph sessions claude] pin toggle', {
          sessionId,
          pinned: false,
        })
      } else {
        pins[sessionId] = { pinnedAt: Date.now() }
        console.info('[glyph sessions claude] pin toggle', {
          sessionId,
          pinned: true,
        })
      }
      return { ...prev, claudePins: pins }
    })
  }, [])

  // Pin-orphan eviction: when a previously-pinned Claude session's
  // .jsonl disappears, drop the pin. Only safe to do when the user is
  // looking at ALL projects - in "current project only" mode a pin
  // pointing at another project's session would look orphaned but
  // isn't actually missing on disk.
  useEffect(() => {
    if (!rightSidebarOpen) return
    if (!showAllProjects) return
    if (claudeNativeLoading) return
    const pins = glyphSettings.claudePins ?? {}
    const pinIds = Object.keys(pins)
    if (pinIds.length === 0) return
    const presentIds = new Set(claudeNativeSessions.map((s) => s.sessionId))
    const orphans = pinIds.filter((id) => !presentIds.has(id))
    if (orphans.length === 0) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- justified: evicts orphan claude-pin entries whose session files vanished; gated by `orphans.length === 0` early return so it only fires when there's stale state to drop.
    setGlyphSettings((prev) => {
      const next = { ...(prev.claudePins ?? {}) }
      for (const id of orphans) {
        delete next[id]
        console.info('[glyph sessions claude] pin orphan evict', {
          sessionId: id,
          reason: 'file gone',
        })
      }
      return { ...prev, claudePins: next }
    })
  }, [
    rightSidebarOpen,
    showAllProjects,
    claudeNativeLoading,
    claudeNativeSessions,
    glyphSettings.claudePins,
  ])

  // Set of currently-pinned Claude session IDs, derived once per pin
  // change so the RightSidebar's filter checks are O(1).
  const pinnedClaudeIdsSet = useMemo(
    () => new Set(Object.keys(glyphSettings.claudePins ?? {})),
    [glyphSettings.claudePins]
  )

  // Context menu for Claude rows. Two actions - open and reveal - both
  // safe and read-only. We deliberately omit "delete" because the JSONL
  // files are Anthropic-owned; Glyph never writes to or removes anything
  // under ~/.claude/projects/ (rule 13). Migrated from a native Tauri
  // popup to the shared ContextMenuShell.
  const handleClaudeNativeContextMenu = useCallback(
    (meta: ClaudeProjectSessionMeta, e: React.MouseEvent) => {
      const isPinned = pinnedClaudeIdsSet.has(meta.sessionId)
      const items: ContextMenuItem[] = [
        {
          id: 'claude-pin',
          label: isPinned
            ? i18n.t('chrome:menus.unpin')
            : i18n.t('chrome:menus.pin'),
          action: () => togglePinClaude(meta.sessionId),
        },
        { kind: 'separator' },
        {
          id: 'claude-open',
          label: i18n.t('chrome:menus.open'),
          action: () => handleOpenClaudeNative(meta),
        },
        {
          id: 'claude-reveal',
          label: i18n.t('chrome:menus.revealInExplorer'),
          action: () => {
            console.info('[glyph backend] invoke reveal_in_file_manager', {
              path: meta.filePath,
            })
            invoke('reveal_in_file_manager', { path: meta.filePath }).catch(
              (err) =>
                console.error('[glyph sessions claude] reveal failed:', err),
            )
          },
        },
      ]
      openContextMenu(e, items, 'claude-native')
    },
    [handleOpenClaudeNative, openContextMenu, pinnedClaudeIdsSet, togglePinClaude]
  )

  // ─── Drag-out from the right sidebar (post-M4) ──────────────────────
  // These three callbacks have to live AFTER claudeNativeSessions is
  // declared because handleDragOutClaude reads it. Putting them in the
  // M2 archive section (where they conceptually belong with popOutArchived)
  // hit a temporal-dead-zone ReferenceError on first render.
  //
  // popOutClaudeNative builds an ephemeral Session with claudeSessionId
  // pre-set so `claude --resume <id>` continues the conversation server-
  // side; the new window's chat starts empty (Glyph never saw the prior
  // messages, same caveat as handleOpenClaudeNative). The source .jsonl
  // on disk is untouched - popout is read-only for Anthropic-owned files.
  const popOutClaudeNative = useCallback(
    (
      meta: ClaudeProjectSessionMeta,
      screenPos?: { x: number; y: number }
    ) => {
      // Dedup against double-fire from poll + dragend on the same
      // gesture. Key is the sessionId since these aren't UUIDs from
      // the tab/archive namespace.
      if (popOutInFlightRef.current.has(meta.sessionId)) {
        console.warn('[glyph sessions claude] pop out already in flight — ignoring', {
          sessionId: meta.sessionId,
        })
        return
      }
      popOutInFlightRef.current.add(meta.sessionId)
      console.info('[glyph sessions claude] pop out', {
        sessionId: meta.sessionId,
        title: meta.title,
        screenPos,
      })
      sessionCounter.current += 1
      const fresh: Session = {
        ...newSession(sessionCounter.current),
        title: meta.title || `claude ${meta.sessionId.slice(0, 8)}`,
        claudeSessionId: meta.sessionId,
        manuallyRenamed: true,
      }
      ;(async () => {
        try {
          const payload = toPersistable(fresh)
          const size = cachedSourceInnerSize
          console.info(
            '[glyph backend] invoke glyph_spawn_session_window (claude native)',
            { sourceSize: size }
          )
          const newLabel = await invoke<string>('glyph_spawn_session_window', {
            payload,
            position: screenPos ? [screenPos.x, screenPos.y] : null,
            size,
          })
          console.info('[glyph sessions claude] pop out ok', { newLabel })
        } catch (e) {
          console.error('[glyph sessions claude] pop out failed:', e)
        } finally {
          popOutInFlightRef.current.delete(meta.sessionId)
        }
      })()
    },
    []
  )

  // Drag-out dispatchers - receive uid/sessionId from the sidebar's
  // document-level dragleave handler, resolve to the underlying row,
  // and route to the popOut* spawners.
  const handleDragOutArchive = useCallback(
    (uid: string, screenPos: { x: number; y: number }) => {
      const target = archivedSessions.find((a) => a.uid === uid)
      if (!target) {
        console.warn('[glyph sessions archive] drag-out: uid not found', {
          uid,
        })
        return
      }
      popOutArchived(target, screenPos)
    },
    [archivedSessions, popOutArchived]
  )

  const handleDragOutClaude = useCallback(
    (sessionId: string, screenPos: { x: number; y: number }) => {
      const meta = claudeNativeSessions.find((m) => m.sessionId === sessionId)
      if (!meta) {
        console.warn('[glyph sessions claude] drag-out: sessionId not found', {
          sessionId,
        })
        return
      }
      popOutClaudeNative(meta, screenPos)
    },
    [claudeNativeSessions, popOutClaudeNative]
  )

  // ─── Cross-window archive sync ──────────────────────────────────────
  // Each Glyph window keeps its own archivedSessions state, but the
  // archive is conceptually a single timeline across windows. Without
  // sync: drag a session out of window A, close the tab in the popped
  // window B → B archives it but A's sidebar never knows. The user
  // expects the session to reappear in A's sidebar.
  //
  // Mechanism: Tauri `emit` broadcasts to every window (and Rust).
  // Listeners apply changes idempotently - if an entry is already in
  // the local archive (add) or not in it (remove), the handler is a
  // no-op. That handles the case where the originating window also
  // receives its own emit (Tauri delivers to all listeners including
  // self): the dedupe check makes self-delivery harmless.
  //
  // Broadcasters live at module scope (hoisted across the file) so
  // earlier mutation sites - including handleCloseSession defined
  // above - can call them without TDZ issues.
  // (Future pin / color sync would emit 'glyph:archive-update' here;
  // restore the broadcaster when that work lands. Kept out of the
  // current tree to keep noUnusedLocals clean.)

  useEffect(() => {
    const unlistens: UnlistenFn[] = []
    ;(async () => {
      try {
        unlistens.push(
          await listen<unknown>('glyph:archive-add', (event) => {
            try {
              const incoming = fromPersisted(event.payload)
              console.info('[glyph archive sync] received add', {
                uid: incoming.uid,
                title: incoming.title,
              })
              setArchivedSessions((arch) => {
                if (arch.some((a) => a.uid === incoming.uid)) return arch
                return capArchive([incoming, ...arch])
              })
            } catch (e) {
              console.error(
                '[glyph archive sync] add payload parse failed',
                e
              )
            }
          })
        )
        unlistens.push(
          await listen<{ uid: string }>('glyph:archive-remove', (event) => {
            const uid = event.payload?.uid
            if (!uid) return
            console.info('[glyph archive sync] received remove', { uid })
            setArchivedSessions((arch) => arch.filter((a) => a.uid !== uid))
          })
        )
        // Phase 0.5 PR3 follow-up: Settings > Accounts > Remove sends
        // this event (via glyph_request_close_session in lib.rs) when
        // the user clicks the inline × on an in-use conversation or
        // "Close all". This window's handleCloseSession owns the React
        // state for its own tabs, so it's the right place to perform
        // the close (archive + drop + re-pick active). Cross-window
        // closes work via Tauri's emit_to targeting the popout's label.
        unlistens.push(
          await listen<{ uid: string }>('glyph:close-session-request', (event) => {
            const uid = event.payload?.uid
            if (!uid) return
            console.info('[glyph account] close-session-request received', { uid })
            const fn = handleCloseSessionRef.current
            if (fn) fn(uid)
          })
        )
        unlistens.push(
          await listen<unknown>('glyph:archive-update', (event) => {
            try {
              const incoming = fromPersisted(event.payload)
              console.info('[glyph archive sync] received update', {
                uid: incoming.uid,
              })
              setArchivedSessions((arch) =>
                arch.map((a) => (a.uid === incoming.uid ? incoming : a))
              )
            } catch (e) {
              console.error(
                '[glyph archive sync] update payload parse failed',
                e
              )
            }
          })
        )
      } catch (e) {
        console.error('[glyph archive sync] listen install failed', e)
      }
    })()
    return () => {
      for (const u of unlistens) u()
    }
  }, [])

  // Context menu for archive rows. Mirrors the tab-strip menu structure
  // so right-click feels identical on both surfaces. Mute is intentionally
  // omitted - archive entries don't stream so per-tab notification
  // controls don't apply. Migrated from a native Tauri popup to the
  // shared ContextMenuShell.
  const handleArchivedContextMenu = useCallback(
    (uid: string, e: React.MouseEvent) => {
      const target = archivedSessions.find((s) => s.uid === uid)
      if (!target) {
        console.warn('[glyph sessions archive] menu: uid not found', { uid })
        return
      }
      const items: ContextMenuItem[] = [
        {
          id: 'archive-pin',
          label: target.pinned
            ? i18n.t('chrome:menus.unpin')
            : i18n.t('chrome:menus.pin'),
          action: () => togglePinArchived(uid),
        },
        { kind: 'separator' },
        {
          id: 'archive-open',
          label: i18n.t('chrome:menus.open'),
          action: () => handleOpenArchived(uid),
        },
        {
          id: 'archive-popout',
          label: i18n.t('chrome:menus.openNewWindow'),
          action: () => popOutArchived(target),
        },
        {
          id: 'archive-duplicate',
          label: i18n.t('chrome:menus.duplicateAsNew'),
          action: () => duplicateArchivedAsTab(target),
        },
        { kind: 'separator' },
        {
          id: 'archive-delete',
          label: i18n.t('chrome:menus.deleteFromArchive'),
          tone: 'danger',
          action: () => deleteArchived(uid),
        },
      ]
      openContextMenu(e, items, 'archive')
    },
    [
      archivedSessions,
      handleOpenArchived,
      popOutArchived,
      duplicateArchivedAsTab,
      deleteArchived,
      togglePinArchived,
      openContextMenu,
    ]
  )

  const handleModelChange = useCallback(
    (value: string | null) => {
      if (!active) return
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, selectedModel: value } : s))
      )
    },
    [active]
  )

  const handlePermissionChange = useCallback(
    (value: PermissionMode) => {
      if (!active) return
      if (value === 'bypassPermissions' && active.permissionMode !== 'bypassPermissions') {
        setBypassConfirmFor(active.uid)
        return
      }
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, permissionMode: value } : s))
      )
    },
    [active]
  )

  const handleEffortChange = useCallback(
    (value: Effort | null) => {
      if (!active) return
      setSessions((prev) =>
        prev.map((s) => (s.uid === active.uid ? { ...s, effort: value } : s))
      )
    },
    [active]
  )

  const handleClearAgent = useCallback(() => {
    if (!active) return
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === active.uid ? { ...s, selectedAgent: null, agentPinned: false } : s
      )
    )
  }, [active])

  // Toggle whether the active agent survives past its next turn. Default
  // behaviour is per-turn (cleared on `sdk:result`); pinning keeps it across
  // subsequent messages until the user explicitly clears it.
  const handleTogglePinAgent = useCallback(() => {
    if (!active) return
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === active.uid ? { ...s, agentPinned: !s.agentPinned } : s
      )
    )
  }, [active])


  // Jump a queued message to the front and (best-effort) cancel the current
  // turn so it fires right away. The queue-drain effect picks up queue[0] as
  // soon as isStreaming flips to false. Other queued messages keep their order.
  const handleQueueFireNow = useCallback(
    (sessionUid: string, messageId: string) => {
      const session = sessions.find((s) => s.uid === sessionUid)
      if (!session) return
      const idx = session.queue.findIndex((q) => q.id === messageId)
      if (idx === -1) return
      if (session.isStreaming) {
        invoke('cancel_session', { sessionUid: session.uid }).catch(() => {
          // best-effort - clearing isStreaming below is what the drain effect cares about
        })
      }
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== sessionUid) return s
          const selected = s.queue[idx]
          if (!selected) return s
          const rest = s.queue.filter((_, i) => i !== idx)
          return {
            ...s,
            queue: [selected, ...rest],
            isStreaming: false,
            streamStartedAt: null,
            liveTokens: null,
          }
        })
      )
    },
    [sessions]
  )

  // Remove a queued message without sending it. Drops both the queue entry
  // and the pending bubble. If it was queue[0] and we're not streaming, the
  // drain effect just moves on to the next entry (or stops if empty).
  const handleQueueCancel = useCallback(
    (sessionUid: string, messageId: string) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.uid !== sessionUid
            ? s
            : {
                ...s,
                queue: s.queue.filter((q) => q.id !== messageId),
                messages: s.messages.filter((m) => m.id !== messageId),
              }
        )
      )
    },
    []
  )

  // Toggle `shell.includeInPrompt` on a ShellBubble. Re-toggling AFTER the
  // entry has been consumed by fireSend is a no-op - the bubble's checkbox
  // becomes a "✓ נשלח" label in that state, so this callback only fires for
  // un-consumed entries. We still guard here in case a race lets one slip
  // through (the bubble could read state from a stale render frame).
  const handleShellTogglePrompt = useCallback(
    (sessionUid: string, messageId: string) => {
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== sessionUid) return s
          let nextValue: boolean | null = null
          const messages = s.messages.map((m) => {
            if (m.id !== messageId || m.role !== 'shell' || !m.shell) return m
            if (m.shell.consumedAt != null) return m
            const flipped = !m.shell.includeInPrompt
            nextValue = flipped
            return { ...m, shell: { ...m.shell, includeInPrompt: flipped } }
          })
          if (nextValue == null) return s
           
          console.info('[glyph shell] toggle includeInPrompt', {
            messageId,
            includeInPrompt: nextValue,
          })
          return { ...s, messages }
        })
      )
    },
    []
  )

  // Append a submission to the composer history for the active workspace.
  // Bash-style dedupe: if the new entry matches the most recent one, we
  // refresh its timestamp rather than push a duplicate. Capped at
  // HISTORY_MAX_PER_WORKSPACE - when exceeded, oldest rolls off.
  //
  // No-ops when there's no active workspace (history is per-cwd) or the
  // text is empty. Called from the Composer on every submit regardless of
  // routing (shell / slash / prompt) - the stored entry is the raw text
  // the user typed.
  const handleHistoryAdd = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (!cwd || !trimmed) return
      setHistoryByWorkspace((prev) => {
        const existing = prev[cwd] ?? []
        const last = existing[existing.length - 1]
        const at = Date.now()
        let next: HistoryEntry[]
        if (last && last.text === trimmed) {
          next = [...existing.slice(0, -1), { text: trimmed, at }]
        } else {
          next = [...existing, { text: trimmed, at }]
        }
        if (next.length > HISTORY_MAX_PER_WORKSPACE) {
          next = next.slice(next.length - HISTORY_MAX_PER_WORKSPACE)
        }
         
        console.info('[glyph history] append', {
          cwd,
          newLength: next.length,
          deduped: !!(last && last.text === trimmed),
        })
        return { ...prev, [cwd]: next }
      })
    },
    [cwd]
  )

  const handleConfirmBypass = useCallback(() => {
    if (!bypassConfirmFor) return
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === bypassConfirmFor ? { ...s, permissionMode: 'bypassPermissions' } : s
      )
    )
    setBypassConfirmFor(null)
  }, [bypassConfirmFor])

  const handleCancelBypass = useCallback(() => {
    setBypassConfirmFor(null)
  }, [])

  const handleCancel = useCallback(async () => {
    if (!active) return
    try {
      await invoke('cancel_session', { sessionUid: active.uid })
    } catch (e) {
      console.error('cancel_session failed:', e)
    }
    setSessions((prev) =>
      prev.map((s) =>
        s.uid === active.uid ? { ...s, isStreaming: false } : s
      )
    )
  }, [active])

  // Live elapsed-time tick. While any session is streaming, force a re-render
  // every 250ms so the "Churned for Xs" indicator updates smoothly.
  const [, setTick] = useState(0)
  useEffect(() => {
    const anyStreaming = sessions.some((s) => s.isStreaming)
    if (!anyStreaming) return
    const t = setInterval(() => setTick((n) => n + 1), 250)
    return () => clearInterval(t)
  }, [sessions])

  // Actually fires the prompt to claude. handleSend below routes through here
  // either directly (idle) or after a queued message's turn finishes.
  const fireSend = useCallback(
    async (
      target: Session,
      text: string,
      attachments: Attachment[]
    ): Promise<void> => {
      const trimmedText = text.trim()
      const promptParts: string[] = []
      // /goal context: prepend the session's goal as a reminder header on
      // every outgoing prompt. We send it every turn (rather than just the
      // first) because claude --print sees only the current prompt + any
      // resumed transcript, and a persistent goal needs to survive context
      // window pressure / summarisation in long sessions.
      if (target.goal && target.goal.trim()) {
        promptParts.push(`[Active session goal]: ${target.goal.trim()}`)
        promptParts.push('')
      }
      // `!`-shell context: every un-consumed ShellBubble whose checkbox is
      // still on rides along with this prompt. After we build the block we
      // mark those entries `consumedAt = now` so they don't re-attach on
      // the next turn (otherwise claude would see the same `!ls` output ten
      // turns later when it's no longer relevant, and context cost grows
      // every turn). Per-entry 4 KiB cap on what gets prepended - the full
      // output stays in the bubble's `shell.stdout`/`stderr` for the copy
      // button. Total prepended block soft-capped at 8 entries / 32 KiB;
      // older entries roll off first.
      const SHELL_PREPEND_MAX_BYTES_PER_ENTRY = 4 * 1024
      const SHELL_PREPEND_MAX_ENTRIES = 8
      const SHELL_PREPEND_MAX_TOTAL_BYTES = 32 * 1024
      const pendingShell = target.messages.filter(
        (m) =>
          m.role === 'shell' &&
          m.shell &&
          m.shell.includeInPrompt &&
          m.shell.consumedAt == null
      )
      const includedShellIds: string[] = []
      if (pendingShell.length > 0) {
        // Take from the end (most recent N entries) so older outputs roll
        // off first when the cap kicks in.
        const candidates = pendingShell.slice(-SHELL_PREPEND_MAX_ENTRIES)
        let totalBytes = 0
        const blocks: string[] = []
        for (const m of candidates) {
          const s = m.shell!
          const tail = (text: string, cap: number) =>
            text.length <= cap
              ? text
              : `…(truncated, last ${cap} bytes)\n${text.slice(-cap)}`
          const stdout = s.stdout ? tail(s.stdout, SHELL_PREPEND_MAX_BYTES_PER_ENTRY) : ''
          const stderr = s.stderr ? tail(s.stderr, SHELL_PREPEND_MAX_BYTES_PER_ENTRY) : ''
          const lines = [`$ ${s.command}`]
          if (stdout) lines.push(stdout)
          if (stderr) lines.push(`(stderr)\n${stderr}`)
          lines.push(
            `(exit ${s.exitCode}${s.timedOut ? ', timed out' : ''} · ${s.durationMs} ms)`
          )
          const block = lines.join('\n')
          if (totalBytes + block.length > SHELL_PREPEND_MAX_TOTAL_BYTES) break
          blocks.push(block)
          includedShellIds.push(m.id)
          totalBytes += block.length
        }
        if (blocks.length > 0) {
          promptParts.push(
            '[Shell output from `!` commands the user ran in Glyph since your last turn]'
          )
          for (const b of blocks) {
            promptParts.push(b)
            promptParts.push('---')
          }
          promptParts.push('')
           
          console.info('[glyph shell] prepend', {
            entries: blocks.length,
            totalBytes,
            ids: includedShellIds,
          })
        }
      }
      if (trimmedText) {
        promptParts.push(trimmedText)
      } else if (attachments.length > 0) {
        promptParts.push(i18n.t('chat:promptAttachmentsHeader'))
      }
      for (const a of attachments) {
        promptParts.push(`@${a.path}`)
      }
      const fullPrompt = promptParts.join('\n')

      const consumedAt = Date.now()
      const consumedShellIds = new Set(includedShellIds)
      setSessions((prev) =>
        prev.map((s) => {
          if (s.uid !== target.uid) return s
          // Auto-rename rule: replace the default `שיחה N` title with a
          // preview of this message's text the first time the user sends
          // something meaningful. The earlier check (messages.length === 0)
          // broke whenever a notice pushed a message into the array first
          // (/goal, /context, queued-message placeholder, etc.) - the
          // session was technically "non-empty" and the rename was
          // skipped. Regex against the default pattern is more robust:
          // it fires on the first real user message regardless of prior
          // notices, AND it leaves manually-renamed sessions (`/rename`)
          // alone because their title no longer matches the pattern.
          const titleIsDefault = /^(?:שיחה|Session) \d+$/.test(s.title)
          const candidate = text.slice(0, 30).trim() || attachments[0]?.name || ''
          // Stamp `consumedAt` on the shell entries that just rode along on
          // this prompt so subsequent turns don't re-attach them. Entries
          // the user opted out of (or that fell off the soft-cap) remain
          // un-consumed and stay eligible until the user clears them.
          const updatedMessages = s.messages.map((m) =>
            m.role === 'shell' && m.shell && consumedShellIds.has(m.id)
              ? { ...m, shell: { ...m.shell, consumedAt } }
              : m
          )
          return {
            ...s,
            error: null,
            isStreaming: true,
            streamStartedAt: Date.now(),
            messages: [
              ...updatedMessages,
              {
                id: crypto.randomUUID(),
                role: 'user',
                text,
                attachments: attachments.length > 0 ? attachments : undefined,
              },
            ],
            title: titleIsDefault && candidate ? candidate : s.title,
          }
        })
      )
      // Phase 6b: gather image-kind attachment paths so the backend can
      // base64-encode them as vision content blocks. Non-image attachments
      // (videos, generic files) keep going through the @<path> text-ref
      // path the prompt already includes. When vision is off in Settings,
      // we pass an empty list and the backend short-circuits.
      //
      // Defense-in-depth double filter: `attachment.kind === 'image'` is
      // the primary check, but we also re-verify the file extension is
      // in the supported set (png/jpg/gif/webp). This catches the edge
      // case where a clipboard paste with a misleading MIME got
      // mis-tagged as kind='image' — without the ext check, those would
      // hit the Rust encoder, fail with UnsupportedMime, and surface as
      // a spurious rejection notice. The Rust side has the canonical
      // check (vision::mime_for_ext); this is purely a UX guard.
      const VISION_EXT_RE = /\.(png|jpe?g|gif|webp)$/i
      const visionEnabled =
        glyphSettings.harness?.imageVision?.enabled !== false
      const imagePaths = visionEnabled
        ? attachments
            .filter((a) => a.kind === 'image' && VISION_EXT_RE.test(a.path))
            .map((a) => a.path)
        : []
      if (imagePaths.length > 0) {
        console.info('[vision wire] sending images', {
          count: imagePaths.length,
          paths: imagePaths,
        })
      }
      try {
        await invoke('start_session', {
          sessionUid: target.uid,
          prompt: fullPrompt,
          resumeId: target.claudeSessionId,
          model: target.selectedModel,
          permissionMode: target.permissionMode,
          effort: target.effort,
          cwd,
          agent: target.selectedAgent,
          addedDirs: target.addedDirs ?? [],
          // PR4: per-account routing. Null when the session has no
          // accountId yet — backend falls back to the default account
          // (same as v0.3 behavior). For loaded sessions this is the
          // accountId stamped by save_sessions backstop.
          accountId: target.accountId ?? null,
          imagePaths,
        })
      } catch (e) {
        const msg = String(e)
        setSessions((prev) =>
          prev.map((s) =>
            s.uid === target.uid
              ? { ...s, error: msg, isStreaming: false, streamStartedAt: null }
              : s
          )
        )
      }
    },
    // `cwd` is captured by the spawn invocation, so the callback must be
    // recreated whenever the active workspace changes - otherwise messages
    // sent after a workspace switch silently keep using the workspace that
    // was active at first render (or the Tauri process's own cwd if no
    // workspace was loaded yet), and claude reads/writes the wrong project.
    [cwd]
  )
  // Publish the freshest fireSend to the forward-reference declared higher
  // up the file. handleSlashAction's chat-prompt cases (/recap, /insights,
  // /review, /security-review, /compact) read .current at invocation time.
  // eslint-disable-next-line react-hooks/refs -- justified: latest-ref publish for handleSlashAction's chat-prompt cases; reading .current at invocation time inside the user-action callback is the documented use of useRef.
  fireSendRef.current = fireSend

  // `!`-prefix shell dispatch. Runs the command in the workspace cwd via
  // glyph_run_shell, appends a ShellBubble to the chat, and (because
  // shell.includeInPrompt defaults true) leaves the entry queued for
  // prepend on the user's next normal turn. Bypasses streaming entirely -
  // shell commands aren't claude turns, no API call, no queue interaction.
  // If the user hits `!cmd` while claude is mid-response, the shell runs
  // immediately and the bubble lands in the transcript alongside the
  // in-flight assistant output.
  const executeShellCommand = useCallback(
    async (sessionUid: string, rawCommand: string) => {
      const command = rawCommand.trim()
       
      console.info('[glyph shell] dispatch', {
        sessionUid,
        commandLen: command.length,
        cwd,
      })
      if (!command) {
        addNotice(sessionUid, i18n.t('chrome:notices.shellBangNoCommand'))
        return
      }
      if (!cwd) {
        addNotice(
          sessionUid,
          i18n.t('chrome:notices.shellBangNeedsWorkspace')
        )
        return
      }
      const messageId = crypto.randomUUID()
      // Optimistic "running" bubble so the user sees something happened.
      // Replaced in place when the backend returns.
      setSessions((prev) =>
        prev.map((s) =>
          s.uid !== sessionUid
            ? s
            : {
                ...s,
                messages: [
                  ...s.messages,
                  {
                    id: messageId,
                    role: 'shell' as Role,
                    text: command,
                    shell: {
                      command,
                      stdout: '',
                      stderr: '(running…)',
                      exitCode: -1,
                      durationMs: 0,
                      timedOut: false,
                      truncatedStdout: false,
                      truncatedStderr: false,
                      includeInPrompt: true,
                    },
                  },
                ],
              }
        )
      )
      try {
         
        console.info('[glyph backend] invoke glyph_run_shell', {
          cwd,
          commandLen: command.length,
        })
        const result = await invoke<{
          stdout: string
          stderr: string
          exit_code: number
          duration_ms: number
          timed_out: boolean
          command: string
          truncated_stdout: boolean
          truncated_stderr: boolean
        }>('glyph_run_shell', { cwd, command })
         
        console.info('[glyph backend] invoke glyph_run_shell result', {
          exit_code: result.exit_code,
          duration_ms: result.duration_ms,
          stdout_len: result.stdout.length,
          stderr_len: result.stderr.length,
          timed_out: result.timed_out,
        })
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== sessionUid
              ? s
              : {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id !== messageId
                      ? m
                      : {
                          ...m,
                          shell: {
                            command: result.command,
                            stdout: result.stdout,
                            stderr: result.stderr,
                            exitCode: result.exit_code,
                            durationMs: result.duration_ms,
                            timedOut: result.timed_out,
                            truncatedStdout: result.truncated_stdout,
                            truncatedStderr: result.truncated_stderr,
                            includeInPrompt: true,
                          },
                        }
                  ),
                }
          )
        )
      } catch (e) {
         
        console.error('[glyph shell] glyph_run_shell failed:', e)
        const errMsg = String(e)
        setSessions((prev) =>
          prev.map((s) =>
            s.uid !== sessionUid
              ? s
              : {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id !== messageId
                      ? m
                      : {
                          ...m,
                          shell: {
                            command,
                            stdout: '',
                            stderr: errMsg,
                            exitCode: -1,
                            durationMs: 0,
                            timedOut: false,
                            truncatedStdout: false,
                            truncatedStderr: false,
                            includeInPrompt: false,
                          },
                        }
                  ),
                }
          )
        )
      }
    },
    [cwd, addNotice]
  )

  const handleSend = useCallback(
    (text: string, attachments: Attachment[]) => {
      const target = active
      if (!target) return
      // `!`-prefix routing. The whole composer text becomes the shell
      // command (after stripping the `!`). Attachments are silently
      // dropped for shell turns - they're claude-prompt artefacts that
      // don't translate to a shell invocation, and surprising the user
      // with "your image is gone" is worse than dropping it cleanly.
      const stripped = text.replace(/^\s+/, '')
      if (stripped.startsWith('!')) {
        const command = stripped.slice(1)
        void executeShellCommand(target.uid, command)
        return
      }
      // If the active session is currently streaming, queue the message; it'll
      // auto-fire when the current turn completes (see the queue-drain effect).
      if (target.isStreaming) {
        // Unified ID across the queue entry and its pending UI bubble. Lets
        // the queued-message buttons (fire-now, cancel) target a specific
        // entry instead of relying on text-match heuristics.
        const pendingId = crypto.randomUUID()
        setSessions((prev) =>
          prev.map((s) => {
            if (s.uid !== target.uid) return s
            return {
              ...s,
              queue: [...s.queue, { id: pendingId, text, attachments }],
              messages: [
                ...s.messages,
                {
                  id: pendingId,
                  role: 'user',
                  text,
                  attachments: attachments.length > 0 ? attachments : undefined,
                  pending: true,
                },
              ],
            }
          })
        )
        return
      }
      fireSend(target, text, attachments)
    },
    [active, fireSend, executeShellCommand]
  )

  // Cancel the current turn AND send a new message immediately. Used by the
  // "החלף" (replace) button + Ctrl+Enter shortcut while streaming. `!`-prefix
  // input bypasses the cancel-and-send flow entirely and dispatches to
  // shell - the user's intent is "run this locally," not "interrupt claude
  // and ask it the same thing", so we keep claude's current turn alive and
  // just append the shell bubble alongside it.
  const handleInterruptSend = useCallback(
    async (text: string, attachments: Attachment[]) => {
      if (!active) return
      const stripped = text.replace(/^\s+/, '')
      if (stripped.startsWith('!')) {
        const command = stripped.slice(1)
        void executeShellCommand(active.uid, command)
        return
      }
      try {
        await invoke('cancel_session', { sessionUid: active.uid })
      } catch (e) {
        console.error('cancel_session failed:', e)
      }
      setTimeout(() => {
        setSessions((prev) =>
          prev.map((s) =>
            s.uid === active.uid
              ? { ...s, isStreaming: false, streamStartedAt: null, liveTokens: null }
              : s
          )
        )
        fireSend({ ...active, isStreaming: false }, text, attachments)
      }, 50)
    },
    [active, fireSend, executeShellCommand]
  )

  // Whenever a session goes from streaming -> idle and has queued prompts,
  // Desktop notification on streaming-done. Per-session edge detection:
  // when a session transitions from isStreaming=true to false AND Glyph's
  // document isn't focused, fire a Web Notification so the user notices
  // the response landed without having to tab back to check. Uses
  // document.hasFocus() rather than visibility because we still want to
  // ping when Glyph is technically visible but another app has focus.
  // Clear the active tab's unread marker whenever the user activates
  // it (with focus). Two paths trigger this:
  //   - User clicks a tab → activeUid changes → if Glyph is focused,
  //     clear that tab's hasUnread.
  //   - Window gets focus while the tab was already active → clear.
  useEffect(() => {
    const clearIfFocused = () => {
      if (!document.hasFocus()) return
      setSessions((prev) => {
        let changed = false
        const next = prev.map((s) => {
          if (s.uid === activeUid && s.hasUnread) {
            changed = true
            return { ...s, hasUnread: false }
          }
          return s
        })
        return changed ? next : prev
      })
    }
    clearIfFocused()
    window.addEventListener('focus', clearIfFocused)
    return () => window.removeEventListener('focus', clearIfFocused)
  }, [activeUid])

  const prevStreamingRef = useRef<Map<string, boolean>>(new Map())
  useEffect(() => {
    sessions.forEach((s) => {
      const wasStreaming = prevStreamingRef.current.get(s.uid) ?? false
      const isStreaming = s.isStreaming
      if (wasStreaming && !isStreaming) {
        // Two conditions decide our reaction:
        //   1. windowAttention: is Glyph's window the foreground app?
        //   2. tabAttention: is THIS session's tab the active one in
        //      our window? (Even if Glyph is focused, a background tab
        //      finishing counts as "unread" for that tab.)
        const windowAttention = document.hasFocus()
        const tabAttention = s.uid === activeUid
        const userIsWatching = windowAttention && tabAttention
         
        console.info('[glyph notify] streaming-done edge', {
          uid: s.uid,
          title: s.title,
          windowAttention,
          tabAttention,
        })
        if (!userIsWatching) {
          // Per-session mute: skip every cue. The user explicitly asked
          // for silence on this tab; we honour that even for the unread
          // dot because the whole point is "don't bug me about this one".
          if (s.muted) {
             
            console.info('[glyph notify] session is muted - skipping cues', { uid: s.uid })
            prevStreamingRef.current.set(s.uid, isStreaming)
            return
          }
          // Mark the tab as unread so the strip shows a dot for it.
          setSessions((prev) =>
            prev.map((p) => (p.uid === s.uid ? { ...p, hasUnread: true } : p)),
          )
          // Audible cue. Skip if Glyph IS focused but the user is just
          // looking at a different tab - the dot covers that case.
          if (!windowAttention) {
            playDoneChime()
          }
          // Desktop notification (only when Glyph is fully unfocused -
          // otherwise the in-app dot is enough).
          if (!windowAttention) {
            try {
              if (typeof Notification === 'undefined') {
                // WebView2 build without Notification API support. No-op.
              } else if (Notification.permission === 'granted') {
                new Notification(`Claude - ${s.title}`, {
                  body:
                    s.totalCost > 0
                      ? i18n.t('chat:notifReplyWithCost', { cost: s.totalCost.toFixed(4) })
                      : i18n.t('chat:notifReply'),
                  tag: `glyph-done-${s.uid}`,
                })
              } else if (Notification.permission !== 'denied') {
                Notification.requestPermission().catch(() => {})
              }
            } catch (e) {
               
              console.warn('[glyph notify] notification failed:', e)
            }
          }
        }
      }
      prevStreamingRef.current.set(s.uid, isStreaming)
    })
  }, [sessions, activeUid])

  // shift the next one and fire it. Use a ref so we don't fire twice for the
  // same queue entry across re-renders.
  const queueDrainGuard = useRef<Set<string>>(new Set())
  useEffect(() => {
    sessions.forEach((s) => {
      if (s.isStreaming) {
        queueDrainGuard.current.delete(s.uid)
        return
      }
      if (s.queue.length === 0) return
      // Guard against firing twice for the same turn.
      const guardKey = `${s.uid}:${s.messages.length}`
      if (queueDrainGuard.current.has(guardKey)) return
      queueDrainGuard.current.add(guardKey)
      const next = s.queue[0]
      // Drop the matching pending bubble by id and shift the queue. fireSend
      // re-appends a fresh (non-pending) bubble so removing here avoids a
      // duplicate.
      setSessions((prev) =>
        prev.map((p) =>
          p.uid !== s.uid
            ? p
            : {
                ...p,
                queue: p.queue.slice(1),
                messages: p.messages.filter((m) => m.id !== next.id),
              }
        )
      )
      fireSend(s, next.text, next.attachments)
    })
  }, [sessions, fireSend])

  // AI-generated session title. The auto-rename in fireSend sets a
  // placeholder (first 30 chars of the user's opening message) so the tab
  // strip gets immediate feedback, but the user pointed out 2026-05-15
  // that the placeholder is a poor summary of the actual discussion -
  // especially when the first message is short ("thanks") and the real
  // content is in claude's response.
  //
  // Fix: after the first complete turn (≥1 non-pending user message AND
  // ≥1 assistant message with text), fire a one-shot glyph_oneshot_prompt
  // that asks claude for a 2–5 word title summarising the conversation.
  // Fires exactly once per session (guarded by ref). Skipped if the user
  // already named the tab via /rename (manuallyRenamed=true) or if title
  // generation already ran.
  const titleGenGuard = useRef<Set<string>>(new Set())
  useEffect(() => {
    sessions.forEach((s) => {
      if (titleGenGuard.current.has(s.uid)) return
      if (s.manuallyRenamed) return
      if (s.isStreaming) return
      const userMsgs = s.messages.filter(
        (m) => m.role === 'user' && !m.pending && m.text.trim().length > 0
      )
      const assistantMsgs = s.messages.filter(
        (m) => m.role === 'assistant' && m.text.trim().length > 0
      )
      if (userMsgs.length === 0 || assistantMsgs.length === 0) return
      // Mark guard BEFORE await - guarantees we only fire once even if
      // React re-renders mid-promise. Failures don't re-arm: title stays
      // at whatever the placeholder rename set it to.
      titleGenGuard.current.add(s.uid)
      const sessionUid = s.uid
       
      console.info('[glyph title] generating AI title for session', {
        uid: sessionUid,
        userCount: userMsgs.length,
        assistantCount: assistantMsgs.length,
      })
      const snippet = [...userMsgs.slice(0, 2), ...assistantMsgs.slice(0, 2)]
        .map((m) => `${m.role}: ${m.text.slice(0, 800)}`)
        .join('\n\n')
      const prompt = [
        'Given the following start of a chat conversation, suggest a concise 2–5 word title that captures the topic.',
        'Reply with ONLY the title - no quotes, no preamble, no trailing period.',
        'Use the same language the conversation is in (Hebrew, English, etc.).',
        'Examples: "Bun migration debugging", "אופטימיזציה של אינדקסים", "React render bug".',
        '',
        '--- conversation start ---',
        snippet,
        '--- end ---',
      ].join('\n')
      ;(async () => {
        try {
           
          console.info('[glyph backend] invoke glyph_oneshot_prompt (for title)', { promptLen: prompt.length })
          // No cwd / model overrides - keep it cheap and fast. Uses
          // claude's default model (typically Sonnet) which is more than
          // sufficient for a 5-word summary.
          const raw = await invoke<string>('glyph_oneshot_prompt', {
            prompt,
            cwd: null,
            model: null,
            // PR4: auto-title generation bills the same account as the
            // session being titled. `s` is the session in this forEach.
            accountId: s.accountId ?? null,
          })
          const cleaned = raw
            .trim()
            .replace(/^["'`]+|["'`]+$/g, '')
            .replace(/[\r\n]+/g, ' ')
            .slice(0, 60)
           
          console.info('[glyph title] AI title result', { uid: sessionUid, title: cleaned })
          if (!cleaned) return
          // Only apply if the user hasn't manually renamed in the meantime.
          setSessions((prev) =>
            prev.map((p) =>
              p.uid !== sessionUid || p.manuallyRenamed ? p : { ...p, title: cleaned }
            )
          )
        } catch (e) {
           
          console.error('[glyph title] generation failed:', e)
        }
      })()
    })
  }, [sessions])

  // App→pane coupling for the chat surface. Single bag, listed flat so the
  // boundary is honest. Step 2-4 of _plans/2026-05-18-split-panes-per-tab.md
  // split these into pane-local vs app-global as the layout tree lands.
  const paneHost: PaneSurfaceHost = {
    tr,
    cwd,
    handleChooseWorkspace,
    scrollRef,
    isScrolledUp,
    setIsScrolledUp,
    findOpen,
    findQuery,
    setFindQuery,
    findOpts,
    setFindOpts,
    findMatches,
    findActiveIndex,
    findStatus,
    findError,
    findDurationMs,
    findPeekOpen,
    setFindPeekOpen,
    findHighlightsByMessage,
    findActiveMatch,
    findPattern,
    handleFindAdvance,
    handleFindJumpTo,
    handleFindClose,
    handleQueueFireNow,
    handleQueueCancel,
    handleShellTogglePrompt,
    handleModelChange,
    handlePermissionChange,
    handleEffortChange,
    handleClearAgent,
    handleTogglePinAgent,
    accountsFile,
    currentWindowAccountId,
    currentWindowLabel,
    setAccountsFile,
    setSessions,
    sessionCounter,
    setActiveUid,
    setSettingsInitialCategory,
    setShowSettings,
    openContextMenu,
    handleSend,
    handleInterruptSend,
    handleCancel,
    pendingInsert,
    setPendingInsert,
    pendingReplace,
    setPendingReplace,
    pendingAttachments,
    setPendingAttachments,
    paletteItems,
    handleSlashAction,
    historyByWorkspace,
    handleHistoryAdd,
    setHistorySearchOpen,
    workspaceFiles,
    glyphSettings,
    updateGlyphSettings,
  }

  // Phase 4 + 5: derive the drift pill once per render so the JSX reads
  // clean AND the show/hide observability hook below has a stable value
  // to diff against. Ties on detectedAtMs (vanishingly rare but possible
  // when two gaps are detected in the same ms tick) are broken by gap.id
  // string compare — keeps the pill deterministic across renders so
  // it doesn't flicker between two candidates.
  const driftPill = useMemo<{ name: string; kind: GapKind } | null>(() => {
    if (glyphSettings.harness?.drift?.banner === false) return null
    const news = featureGaps.filter((g) => g.status === 'new')
    if (news.length === 0) return null
    const latest = news.reduce((acc, g) => {
      if (g.detectedAtMs > acc.detectedAtMs) return g
      if (g.detectedAtMs === acc.detectedAtMs && g.id > acc.id) return g
      return acc
    }, news[0])
    return { name: latest.name, kind: latest.kind }
  }, [featureGaps, glyphSettings.harness?.drift?.banner])

  // Phase 5: observability sweep — log every pill visibility transition
  // so a "why did the pill flicker?" question is answerable from the
  // console. Refs hold the previous value so the effect only fires on
  // actual changes, not on every render.
  const prevDriftPillRef = useRef<{ name: string; kind: GapKind } | null>(null)
  useEffect(() => {
    const prev = prevDriftPillRef.current
    if (!prev && driftPill) {
      console.info('[drift banner] show', {
        name: driftPill.name,
        kind: driftPill.kind,
      })
    } else if (prev && !driftPill) {
      console.info('[drift banner] hide')
    } else if (prev && driftPill && prev.name !== driftPill.name) {
      console.info('[drift banner] switch', {
        from: prev.name,
        to: driftPill.name,
      })
    }
    prevDriftPillRef.current = driftPill
  }, [driftPill])

  return (
    <div className="h-full bg-surface-1 text-fg-1 flex flex-col">
      <StatusBar
        active={active}
        cwd={cwd}
        config={glyphSettings.statusBar}
        onChooseWorkspace={handleChooseWorkspace}
        onWorkspaceContextMenu={(e) => {
          openContextMenu(
            e,
            [
              {
                id: 'reveal',
                label: i18n.t('chrome:menus.revealInExplorer'),
                enabled: !!cwd,
                action: () => handleRevealWorkspace(),
              },
              {
                id: 'rename',
                label: i18n.t('chrome:menus.rename'),
                enabled: !!cwd,
                action: () => setWorkspaceRenaming(true),
              },
              {
                id: 'switch',
                label: i18n.t('chrome:menus.switchWorkspace'),
                action: () => handleChooseWorkspace(),
              },
            ],
            'workspace',
          )
        }}
        onWorkspaceDoubleClick={() => setWorkspaceRenaming(true)}
        renaming={workspaceRenaming}
        onRenameCommit={handleWorkspaceRenameCommit}
        onRenameCancel={() => setWorkspaceRenaming(false)}
        onOpenAccount={() => setAccountModalOpen(true)}
        gitBranch={gitBranch}
        onOpenBranchPicker={() => setBranchPickerOpen(true)}
        resolvedTheme={resolvedTheme}
        onToggleTheme={() => {
          // Click toggle: swap appearance, picking the Glyph sibling of the
          // opposite appearance. Clears themeAutoPair so the explicit user
          // pick takes precedence over OS-pref following (users who want
          // "follow OS" still have it via the picker; this binary toggle
          // is the legacy fast path). PR1b's full picker will offer sibling
          // swap within the active theme's family (e.g. Latte <-> Mocha)
          // instead of jumping back to Glyph defaults.
          const nextId =
            resolvedTheme === 'dark' ? 'glyph-light' : 'glyph-dark'
          updateGlyphSettings({
            themeId: nextId,
            themeAutoPair: undefined,
          })
        }}
        onOpenThemePicker={() => setThemePickerOpen(true)}
        onOpenSettings={() => {
          console.info('[glyph settings] view opened', { source: 'header-prop' })
          setShowSettings(true)
        }}
        onOpenAbout={() => {
          console.info('[glyph about] modal opened', { source: 'logo-menu' })
          setAboutOpen(true)
        }}
        openContextMenu={openContextMenu}
        language={glyphSettings.language ?? 'system'}
        resolvedLanguage={resolveActiveLanguage(glyphSettings.language ?? 'system')}
        onCycleLanguage={() => {
          const current: LanguageChoice = glyphSettings.language ?? 'system'
          // Click cycle order: system → en → he → system. Picked to put
          // 'system' first so a single click off Auto goes to English (the
          // default for new accounts), then a second click goes to Hebrew.
          const next: LanguageChoice =
            current === 'system' ? 'en' : current === 'en' ? 'he' : 'system'
          console.info('[glyph i18n] cycle apply', { from: current, to: next })
          updateGlyphSettings({ language: next })
        }}
        onPickLanguage={(choice) => {
          console.info('[glyph i18n] pick apply', {
            from: glyphSettings.language ?? 'system',
            to: choice,
          })
          updateGlyphSettings({ language: choice })
        }}
        driftPill={driftPill}
        onOpenClaudeCoverage={() => {
          console.info('[drift pill] open settings claudeCoverage')
          setSettingsInitialCategory('claudeCoverage')
          setShowSettings(true)
        }}
      />
      <TabStrip
        sessions={tabSessions}
        activeUid={activeUid}
        renamingUid={tabRenamingUid}
        onSelect={setActiveUid}
        onNew={handleNewSession}
        onClose={handleCloseSession}
        accountColorById={accountColorById}
        onContextMenu={(uid, e) => {
          const target = sessions.find((s) => s.uid === uid)
          if (!target) return
          // Step 3b fix: targetTabIdx counts primaries only, so
          // "rightmost tab" and "leftmost tab" gating ignores secondary
          // panes that live inside split tabs.
          const targetTabIdx = tabSessions.findIndex((s) => s.uid === uid)
          const onlyOneLeft = tabSessions.length <= 1
          const items: ContextMenuItem[] = [
            {
              id: 'rename',
              label: i18n.t('chrome:menus.rename'),
              action: () => {
                setActiveUid(uid)
                setTabRenamingUid(uid)
              },
            },
            {
              id: 'color',
              label: target.color
                ? i18n.t('chrome:menus.changeColor', { color: target.color })
                : i18n.t('chrome:menus.pickColor'),
              action: () => setTabColorPickerUid(uid),
            },
            {
              id: 'workspace',
              label: target.workspaceCwd
                ? i18n.t('chrome:menus.setTabWorkspaceWithCurrent', {
                    name: basename(target.workspaceCwd),
                  })
                : i18n.t('chrome:menus.setTabWorkspace'),
              action: async () => {
                try {
                  const result = await openFileDialog({
                    multiple: false,
                    directory: true,
                    title: i18n.t('chat:dialogs.pickWorkspace'),
                  })
                  if (typeof result === 'string' && result) {
                    console.info('[glyph tabstrip] set workspace for tab', {
                      uid: target.uid,
                      path: result,
                    })
                    setSessions((prev) =>
                      prev.map((s) =>
                        s.uid === target.uid
                          ? { ...s, workspaceCwd: result }
                          : s,
                      ),
                    )
                  }
                } catch (e) {
                  console.error('[glyph tabstrip] workspace picker failed', e)
                }
              },
            },
            {
              id: 'mute',
              label: target.muted
                ? i18n.t('chrome:menus.unmute')
                : i18n.t('chrome:menus.mute'),
              action: () => {
                console.info('[glyph tabstrip] toggle mute', {
                  uid: target.uid,
                  from: !!target.muted,
                })
                setSessions((prev) =>
                  prev.map((s) =>
                    s.uid === target.uid ? { ...s, muted: !s.muted } : s,
                  ),
                )
              },
            },
            {
              id: 'duplicate',
              label: i18n.t('chrome:menus.duplicateSession'),
              action: () => {
                const dup: Session = {
                  ...newSession(sessionCounter.current + 1),
                  title: `${target.title} (${i18n.t('chrome:menus.duplicateSuffix')})`,
                  selectedModel: target.selectedModel,
                  permissionMode: target.permissionMode,
                  effort: target.effort,
                  color: target.color,
                  goal: target.goal,
                  addedDirs: target.addedDirs,
                  manuallyRenamed: true,
                }
                sessionCounter.current += 1
                console.info('[glyph tabstrip] duplicating session', {
                  from: target.uid,
                  to: dup.uid,
                })
                setSessions((prev) => [...prev, dup])
                setActiveUid(dup.uid)
              },
            },
            ...(() => {
              // Step 3b+: surface Split actions on the tab-strip context
              // menu so users discover the feature where they already
              // right-click. The workspace-pill menu still works for
              // splitting a *non-primary* pane (different surface in a
              // multi-pane tab). uid here is always the tab's primary,
              // so we pass it explicitly to splitActivePane so the right
              // tab is split even if the right-clicked tab isn't the
              // currently active one.
              const targetTab = tabs.find((t) => t.id === uid)
              const targetTabDepth = targetTab
                ? layoutDepth(targetTab.layout)
                : 0
              const canSplit =
                !!targetTab && targetTabDepth < MAX_LAYOUT_DEPTH
              const depthHint = canSplit
                ? undefined
                : i18n.t('chrome:menus.splitDepthCapHint')
              const splitItems: ContextMenuItem[] = [
                { kind: 'separator' },
                {
                  id: 'split-right',
                  label: i18n.t('chrome:menus.splitRight'),
                  enabled: canSplit,
                  title: depthHint,
                  action: () => splitActivePane('row', 'after', uid),
                },
                {
                  id: 'split-left',
                  label: i18n.t('chrome:menus.splitLeft'),
                  enabled: canSplit,
                  title: depthHint,
                  action: () => splitActivePane('row', 'before', uid),
                },
                {
                  id: 'split-down',
                  label: i18n.t('chrome:menus.splitDown'),
                  enabled: canSplit,
                  title: depthHint,
                  action: () => splitActivePane('col', 'after', uid),
                },
                {
                  id: 'split-up',
                  label: i18n.t('chrome:menus.splitUp'),
                  enabled: canSplit,
                  title: depthHint,
                  action: () => splitActivePane('col', 'before', uid),
                },
              ]
              return splitItems
            })(),
            { kind: 'separator' },
            {
              id: 'close-others',
              label: i18n.t('chrome:menus.closeOthers'),
              enabled: !onlyOneLeft,
              action: () => {
                console.info('[glyph tabstrip] close others', { keep: uid })
                // Step 3b fix: keep the target tab AND its secondary
                // panes (parentTabId === uid). Drop everything else —
                // other primaries plus their secondaries. Without the
                // secondary-aware filter, "Close others" would also
                // drop the target tab's own split, silently collapsing
                // it back to a single pane.
                const keepSecondaries = new Set(
                  sessions
                    .filter((s) => s.parentTabId === uid)
                    .map((s) => s.uid),
                )
                const toClose = sessions.filter(
                  (s) => s.uid !== uid && !keepSecondaries.has(s.uid),
                )
                // Step 5a: cancel mid-stream subprocesses for everything
                // being closed so no orphan token spend leaks past.
                for (const s of toClose) {
                  if (s.isStreaming) {
                     
                    console.info('[panes close] cancel mid-stream subprocess', {
                      uid: s.uid,
                    })
                    invoke('cancel_session', { sessionUid: s.uid }).catch(
                      (e) =>
                         
                        console.warn('[panes close] cancel_session failed', {
                          uid: s.uid,
                          e,
                        }),
                    )
                  }
                }
                // Archive only primaries (tab sessions) with real history.
                // Secondaries share the tab's conceptual conversation
                // and don't earn their own archive entries.
                const toArchive = toClose.filter(
                  (s) =>
                    !s.parentTabId &&
                    (s.claudeSessionId || s.messages.length > 0),
                )
                if (toArchive.length > 0) {
                  setArchivedSessions((arch) => {
                    const filtered = arch.filter(
                      (a) => !toArchive.some((c) => c.uid === a.uid)
                    )
                    const next = capArchive([
                      ...toArchive.map((s) => ({ ...s, archivedAt: Date.now() })),
                      ...filtered,
                    ])
                    return next
                  })
                }
                const survivors = sessions.filter(
                  (s) => s.uid === uid || keepSecondaries.has(s.uid),
                )
                setSessions(survivors)
                setActiveUid(uid)
              },
            },
            {
              id: 'close-right',
              label: i18n.t('chrome:menus.closeRight'),
              // RTL: tab strip flows right-to-left, so "right" of the
              // target means LOWER tab indices. targetTabIdx is computed
              // against tabSessions (primaries only) so secondaries
              // inside split tabs don't shift the count.
              enabled: targetTabIdx > 0,
              action: () => {
                console.info('[glyph tabstrip] close to right', {
                  idx: targetTabIdx,
                })
                // Step 3b fix: close primaries at lower tab-index AND
                // their secondaries. Without the tabSessions-aware
                // computation, secondaries interleaved in the raw
                // sessions array would scramble which tabs got closed.
                const closingTabUids = new Set(
                  tabSessions.slice(0, targetTabIdx).map((s) => s.uid),
                )
                const toClose = sessions.filter(
                  (s) =>
                    closingTabUids.has(s.uid) ||
                    (s.parentTabId !== undefined &&
                      closingTabUids.has(s.parentTabId)),
                )
                for (const s of toClose) {
                  if (s.isStreaming) {
                     
                    console.info('[panes close] cancel mid-stream subprocess', {
                      uid: s.uid,
                    })
                    invoke('cancel_session', { sessionUid: s.uid }).catch(
                      (e) =>
                         
                        console.warn('[panes close] cancel_session failed', {
                          uid: s.uid,
                          e,
                        }),
                    )
                  }
                }
                const toArchive = toClose.filter(
                  (s) =>
                    !s.parentTabId &&
                    (s.claudeSessionId || s.messages.length > 0),
                )
                if (toArchive.length > 0) {
                  setArchivedSessions((arch) => {
                    const filtered = arch.filter(
                      (a) => !toArchive.some((c) => c.uid === a.uid)
                    )
                    const next = capArchive([
                      ...toArchive.map((s) => ({ ...s, archivedAt: Date.now() })),
                      ...filtered,
                    ])
                    return next
                  })
                }
                const closingUids = new Set(toClose.map((s) => s.uid))
                setSessions((prev) =>
                  prev.filter((s) => !closingUids.has(s.uid)),
                )
              },
            },
            { kind: 'separator' },
            {
              id: 'popout',
              label: i18n.t('chrome:menus.openNewWindow'),
              // No last-tab guard: popOutSession backfills a fresh empty
              // tab in this window if popping would empty it.
              action: () => popOutSession(target),
            },
            { kind: 'separator' },
            {
              id: 'close',
              label: i18n.t('chrome:menus.close'),
              tone: 'danger',
              action: () => handleCloseSession(uid),
            },
          ]
          openContextMenu(e, items, 'tabstrip')
        }}
        onStartRename={(uid) => {
           
          console.info('[glyph tabstrip] start inline rename', { uid })
          setActiveUid(uid)
          setTabRenamingUid(uid)
        }}
        onCommitRename={(uid, next) => {
           
          console.info('[glyph tabstrip] commit rename', { uid, next })
          setSessions((prev) =>
            prev.map((s) =>
              s.uid === uid ? { ...s, title: next, manuallyRenamed: true } : s
            )
          )
          setTabRenamingUid(null)
        }}
        onCancelRename={() => {
           
          console.info('[glyph tabstrip] cancel rename')
          setTabRenamingUid(null)
        }}
        onDragOut={(uid, screenPos) => {
           
          console.info('[glyph tabstrip] drag-out triggered', { uid, screenPos })
          const target = sessions.find((s) => s.uid === uid)
          if (target) popOutSession(target, screenPos)
        }}
        onReorder={(sourceUid, targetUid) => {
          // Move the source tab to occupy the target tab's slot. Because
          // the strip flows RTL (rightmost = newest), the indices in the
          // sessions array map: index 0 == visually-rightmost. Dropping
          // source onto target should put source at target's index and
          // shift the displaced tabs.
           
          console.info('[glyph tabstrip] reorder', { sourceUid, targetUid })
          if (sourceUid === targetUid) return
          setSessions((prev) => {
            const sourceIdx = prev.findIndex((s) => s.uid === sourceUid)
            const targetIdx = prev.findIndex((s) => s.uid === targetUid)
            if (sourceIdx < 0 || targetIdx < 0) return prev
            const next = prev.slice()
            const [moved] = next.splice(sourceIdx, 1)
            const insertAt = next.findIndex((s) => s.uid === targetUid)
            next.splice(insertAt, 0, moved)
            return next
          })
        }}
      />
      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar wrapper. Always mounted; width animates between 0 and
            SIDEBAR_CSS_WIDTH via CSS transition. The Rust task that drives
            the OS window resize uses the SAME duration + easing, so the
            content area on the right of the sidebar stays a constant width
            throughout - the centered chat doesn't re-position. The Sidebar
            child keeps its natural w-64 width; overflow-hidden clips it
            when the wrapper is narrower. */}
        <div
          style={{
            width: sidebarOpen ? SIDEBAR_CSS_WIDTH : 0,
            transition: `width ${SIDEBAR_ANIM_MS}ms cubic-bezier(0.33, 1, 0.68, 1)`,
          }}
          className="shrink-0 overflow-hidden"
          aria-hidden={!sidebarOpen}
        >
          <Sidebar
            cwd={cwd}
            entries={sidebarEntries}
            onFileClick={handleSidebarFileClick}
            onNewFile={handleNewFile}
            onRefresh={refreshSidebar}
            onContextMenu={showFileTreeContextMenu}
            onMoveInto={moveIntoFolder}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            refreshNonce={refreshNonce}
            selection={selection}
            onSelect={handleSelect}
            onClearSelection={handleClearSelection}
            onSetSelection={handleSetSelection}
            renamingPath={renamingPath}
            onRenameCommit={handleRenameCommit}
            onRenameCancel={handleRenameCancel}
          />
        </div>
        {/* Unified edge toggle. Sits between the sidebar (or its absence) and
            the main content. Distinct background so the boundary is visible
            against both the gray-100 sidebar and the gray-50 chat area.
            When closed, a folder glyph sits above the chevron so the rail
            itself identifies what's behind it without a hover (see
            _plans/2026-05-17-sidebar-rail-affordance.md). */}
        <button
          onClick={() => toggleSidebar()}
          className="group w-4 shrink-0 border-x border-default bg-surface-3 hover:bg-border-strong active:bg-border-strong flex flex-col items-center justify-center gap-0.5 transition-colors"
          title={sidebarOpen ? 'Hide file tree' : 'Show file tree'}
          aria-label={sidebarOpen ? 'Hide file tree' : 'Show file tree'}
        >
          {!sidebarOpen && (
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-3 h-3 text-fg-2 group-hover:text-fg-1 transition-colors"
              aria-hidden="true"
            >
              <path d="M2 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5z" />
            </svg>
          )}
          <span className="text-base font-extrabold leading-none text-fg-1 group-hover:text-fg-1 select-none transition-colors">
            {sidebarOpen ? '›' : '‹'}
          </span>
        </button>
        <div className="flex-1 flex flex-col overflow-hidden">
          <ResizableLayout
            tab={activeTab}
            sessions={sessions}
            host={paneHost}
            activePaneId={activeUid}
            onFocusPane={setActiveUid}
            onPaneContextMenu={openPaneActionsMenu}
            onUpdateRatios={handleUpdateRatios}
            onClosePane={closeActivePane}
          />
          {crossAccountResume && (() => {
            const archAcct = accountsFile?.accounts.find(
              (a) => a.id === crossAccountResume.archivedAcctId,
            )
            const curAcct = crossAccountResume.currentAcctId
              ? accountsFile?.accounts.find(
                  (a) => a.id === crossAccountResume.currentAcctId,
                ) ?? null
              : null
            return (
              <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
                <div className="bg-surface-0 rounded-lg shadow-xl max-w-md w-full p-5 flex flex-col gap-4">
                  <h3 className="text-base font-semibold text-fg-1">
                    {tr('account:resumePrompt.title', { label: archAcct?.label ?? '?' })}
                  </h3>
                  <p className="text-sm text-fg-1">
                    {tr('account:resumePrompt.body', {
                      archived: archAcct?.label ?? '?',
                      current: curAcct?.label ?? tr('account:resumePrompt.noAccount'),
                    })}
                  </p>
                  <div className="flex flex-col gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        // "Switch and resume": use the archived's account
                        // for this tab, preserve claudeSessionId so
                        // --resume can pick up the server-side history.
                        // Also re-bind the window default to this account
                        // so subsequent tabs in this window default to it
                        // (matches the user's signal that "I'm working
                        // in account X right now").
                        try {
                          await invoke('glyph_set_window_account', {
                            windowLabel: currentWindowLabel,
                            accountId: crossAccountResume.archivedAcctId,
                          })
                          setAccountsFile((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  perWindowAccount: {
                                    ...prev.perWindowAccount,
                                    [currentWindowLabel]:
                                      crossAccountResume.archivedAcctId,
                                  },
                                }
                              : prev,
                          )
                          void emit('glyph:accounts-changed', {})
                        } catch (e) {
                          console.warn(
                            '[glyph account] resume-switch set window failed',
                            e,
                          )
                        }
                        // eslint-disable-next-line react-hooks/refs -- justified: called from an async onClick handler, not during render; finalizeOpenArchived mutates sessionCounter.current internally which is the intended use of useRef.
                        finalizeOpenArchived(
                          crossAccountResume.entryUid,
                          crossAccountResume.archivedAcctId,
                          false, // keep claudeSessionId
                        )
                        setCrossAccountResume(null)
                      }}
                      className="text-start rounded border border-fg-1 bg-fg-1 text-white px-3 py-2 hover:bg-fg-1"
                    >
                      <div className="text-sm font-medium">
                        {tr('account:resumePrompt.switchAndResume', {
                          label: archAcct?.label ?? '?',
                        })}
                      </div>
                      <div className="text-xs opacity-80 mt-0.5">
                        {tr('account:resumePrompt.switchAndResumeHint')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        // "Start fresh under current account": drop
                        // claudeSessionId so claude starts a new
                        // server-side session. UI history stays visible.
                        finalizeOpenArchived(
                          crossAccountResume.entryUid,
                          crossAccountResume.currentAcctId ?? undefined,
                          true, // drop claudeSessionId
                        )
                        setCrossAccountResume(null)
                      }}
                      className="text-start rounded border border-strong px-3 py-2 hover:bg-surface-1"
                    >
                      <div className="text-sm font-medium text-fg-1">
                        {tr('account:resumePrompt.startFresh', {
                          label: curAcct?.label ?? tr('account:resumePrompt.noAccount'),
                        })}
                      </div>
                      <div className="text-xs text-fg-2 mt-0.5">
                        {tr('account:resumePrompt.startFreshHint')}
                      </div>
                    </button>
                  </div>
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      autoFocus
                      onClick={() => setCrossAccountResume(null)}
                      className="px-3 py-1.5 text-sm text-fg-1 hover:bg-surface-2 rounded"
                    >
                      {tr('account:resumePrompt.cancel')}
                    </button>
                  </div>
                </div>
              </div>
            )
          })()}
          {historySearchOpen && (
            <HistorySearchModal
              history={cwd ? historyByWorkspace[cwd] ?? [] : []}
              onPick={(text) => {
                setPendingReplace(text)
                setHistorySearchOpen(false)
              }}
              onClose={() => setHistorySearchOpen(false)}
            />
          )}
        </div>
        {/* Right-edge toggle. Mirror of the left edge toggle above -
            sits between the chat content and the right sidebar (or its
            absence). Identical chrome so both edges feel symmetric.
            When closed, a clock glyph sits above the chevron so the rail
            itself identifies what's behind it without a hover (see
            _plans/2026-05-17-sidebar-rail-affordance.md). */}
        <button
          onClick={() => toggleRightSidebar()}
          className="group w-4 shrink-0 border-x border-default bg-surface-3 hover:bg-border-strong active:bg-border-strong flex flex-col items-center justify-center gap-0.5 transition-colors"
          title={rightSidebarOpen ? 'Hide history' : 'Show history'}
          aria-label={rightSidebarOpen ? 'Hide history' : 'Show history'}
        >
          {!rightSidebarOpen && (
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-3 h-3 text-fg-2 group-hover:text-fg-1 transition-colors"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6" />
              <path d="M8 5v3l2 1.5" />
            </svg>
          )}
          <span className="text-base font-extrabold leading-none text-fg-1 group-hover:text-fg-1 select-none transition-colors">
            {rightSidebarOpen ? '‹' : '›'}
          </span>
        </button>
        {/* Right sidebar wrapper. Mirror of the left wrapper at the top
            of this flex container. Width animates between 0 and
            RIGHT_SIDEBAR_INITIAL_WIDTH via CSS transition; the Rust task
            grows the OS window rightward by the same delta over the same
            duration, so chat content keeps its exact pixel width. */}
        <div
          style={{
            width: rightSidebarOpen ? rightSidebarWidth : 0,
            // CSS transition off during drag so the width tracks the
            // pointer exactly; on otherwise so open/close still eases.
            transition: isResizingRight
              ? 'none'
              : `width ${SIDEBAR_ANIM_MS}ms cubic-bezier(0.33, 1, 0.68, 1)`,
          }}
          className="shrink-0 overflow-hidden"
          aria-hidden={!rightSidebarOpen}
        >
          <RightSidebar
            width={rightSidebarWidth}
            onClose={() => toggleRightSidebar()}
            onResizeStart={handleRightSidebarResizeStart}
            onResizeMove={handleRightSidebarResizeMove}
            onResizeEnd={handleRightSidebarResizeEnd}
            onResizeReset={handleRightSidebarResizeReset}
            archivedSessions={archivedSessions}
            formatRelativeTime={formatHebrewRelativeTime}
            onOpenArchived={handleOpenArchived}
            onContextMenuArchived={handleArchivedContextMenu}
            claudeNativeSessions={claudeNativeFiltered}
            claudeNativeLoading={claudeNativeLoading}
            claudeNativeError={claudeNativeError}
            showAllProjects={showAllProjects}
            onToggleAllProjects={() => {
              setShowAllProjects((v) => {
                const next = !v
                console.info('[glyph sessions claude] scope toggle', {
                  next: next ? 'all' : 'current',
                })
                return next
              })
            }}
            onOpenClaudeNative={handleOpenClaudeNative}
            onContextMenuClaudeNative={handleClaudeNativeContextMenu}
            pinnedClaudeIds={pinnedClaudeIdsSet}
            onDragOutArchive={handleDragOutArchive}
            onDragOutClaude={handleDragOutClaude}
          />
        </div>
      </div>
      {bypassConfirmFor && (
        <BypassConfirmModal
          onConfirm={handleConfirmBypass}
          onCancel={handleCancelBypass}
        />
      )}
      {quickPicker && active && (() => {
        const close = () => setQuickPicker(null)
        if (quickPicker === 'model') {
          return (
            <QuickPicker
              title={tr('modals:quickPicker.modelTitle')}
              options={modelChoices().map((c) => ({
                value: c.value,
                label: c.label,
              }))}
              current={active.selectedModel ?? ''}
              onSelect={(v) => {
                handleModelChange(v || null)
                close()
              }}
              onClose={close}
            />
          )
        }
        if (quickPicker === 'effort') {
          return (
            <QuickPicker
              title={tr('modals:quickPicker.effortTitle')}
              options={effortChoices().map((c) => ({
                value: c.value ?? '',
                label: c.label,
              }))}
              current={active.effort ?? ''}
              onSelect={(v) => {
                handleEffortChange((v || null) as Effort | null)
                close()
              }}
              onClose={close}
            />
          )
        }
        if (quickPicker === 'permissions') {
          return (
            <QuickPicker
              title={tr('modals:quickPicker.permissionsTitle')}
              options={permissionChoices().map((c) => ({
                value: c.value,
                label: `${c.icon} ${c.label}`,
                description: c.description,
              }))}
              current={active.permissionMode}
              onSelect={(v) => {
                handlePermissionChange(v as PermissionMode)
                close()
              }}
              onClose={close}
            />
          )
        }
        return null
      })()}
      {transientPty && (
        <TransientPtyModal
          title={transientPty.title}
          command={transientPty.command}
          args={transientPty.args}
          cwd={cwd}
          onClose={() => setTransientPty(null)}
          onSuccess={transientPty.onSuccess}
        />
      )}
      {showSettings && (
        <SettingsView
          settings={glyphSettings}
          onPatch={(patch) => updateGlyphSettings(patch)}
          onClose={() => {
            console.info('[glyph settings] view closed')
            setShowSettings(false)
            // Clear the deep-link bootstrap so the next opening starts
            // at the user's last category, not the safe-mode landing.
            setSettingsInitialCategory(null)
            setSettingsResetArmed(false)
          }}
          initialCategory={settingsInitialCategory}
          initialResetArmed={settingsResetArmed}
          defaultAppearance={DEFAULT_APPEARANCE}
          defaultTypography={DEFAULT_TYPOGRAPHY}
          defaultLayout={DEFAULT_LAYOUT}
          defaultComposer={DEFAULT_COMPOSER}
          defaultSessionDefaults={DEFAULT_SESSION_DEFAULTS}
          defaultCodeViewer={DEFAULT_CODE_VIEWER}
          defaultWindow={DEFAULT_WINDOW}
          defaultPrivacy={DEFAULT_PRIVACY}
          keybindingActions={(
            Object.keys(DEFAULT_KEYBINDINGS) as KeybindingActionId[]
          ).map((id) => ({
            id,
            label: tr(KEYBINDING_ACTION_I18N_KEYS[id]),
            defaultChord: DEFAULT_KEYBINDINGS[id],
          }))}
          presets={GLYPH_PRESETS.map((p) => ({
            id: p.id,
            label: tr(`settings:appearanceSection.presetCatalog.${p.id}.label`),
            description: tr(
              `settings:appearanceSection.presetCatalog.${p.id}.description`
            ),
          }))}
          // 'inherit' (copy from active tab) and '' (claude's built-in
          // default) are localized; brand/pinned model names stay
          // literal so Anthropic terminology matches the CLI exactly.
          modelOptions={[
            { value: 'inherit', label: tr('settings:sessionModels.inherit') },
            ...modelChoices().map((c) =>
              c.value === ''
                ? { value: c.value, label: tr('settings:sessionModels.systemDefault') }
                : { value: c.value, label: c.label }
            ),
          ]}
          onApplyPreset={(id) => {
            const found = GLYPH_PRESETS.find((p) => p.id === id)
            if (found) applyPreset(found)
            else console.warn('[glyph settings] unknown preset id', { id })
          }}
          userThemes={userThemes}
          activeThemeId={glyphSettings.themeId}
          // The Customize button forks the currently-active theme as
          // the editor's starting palette. Editing an existing user
          // theme is initiated by clicking the per-card Edit affordance,
          // which passes a ThemeMetaShape (narrow id+swatches view).
          // We resolve back to the full ThemeMeta from userThemes so
          // the editor gets the palette + cmKey on first render.
          onOpenThemeEditor={(initialThemeShape) => {
            const initialTheme = initialThemeShape
              ? userThemes.find((t) => t.id === initialThemeShape.id)
              : undefined
            console.info('[glyph themes] editor opened', {
              source: initialTheme ? 'edit-existing' : 'customize-button',
              initialId: initialTheme?.id,
            })
            setThemeEditorState({ initialTheme })
          }}
          onDeleteUserTheme={(slug) => {
            void deleteUserTheme(slug)
          }}
          onImportUserTheme={() => {
            void importUserTheme()
          }}
          onImportUserThemeFromUrl={() => {
            // Prompt for the URL via the native dialog. Not the
            // prettiest UX but it doesn't require a new modal
            // component; the simpler path delivers the value. A
            // proper inline input is a future polish.
            const raw = window.prompt(
              'Paste an HTTPS URL to a Glyph theme JSON file:'
            )
            if (!raw) {
              console.info('[glyph themes] import-from-url cancelled')
              return
            }
            void importUserThemeFromUrl(raw).catch((e) => {
              console.warn('[glyph themes] import-from-url failed', e)
              alert(`Import from URL failed: ${e.message ?? e}`)
            })
          }}
          featureGaps={featureGaps}
          onSetGapStatus={async (gapId, status) => {
            try {
              await invoke('glyph_set_gap_status', { gapId, status })
              setFeatureGaps((prev) =>
                prev.map((g) => (g.id === gapId ? { ...g, status } : g))
              )
            } catch (e) {
              console.error('[drift gaps] set_status failed', { gapId, status, e })
            }
          }}
          onDismissAllGaps={async () => {
            try {
              const flipped = await invoke<number>('glyph_dismiss_all_gaps')
              console.info('[drift gaps] dismiss_all flipped', { flipped })
              setFeatureGaps((prev) =>
                prev.map((g) =>
                  g.status === 'new' ? { ...g, status: 'acknowledged' } : g
                )
              )
            } catch (e) {
              console.error('[drift gaps] dismiss_all failed', e)
            }
          }}
          claudeVersionInfo={claudeVersionInfo}
        />
      )}
      {themeEditorState && (
        <ThemeEditor
          initialTheme={themeEditorState.initialTheme}
          activeThemeId={glyphSettings.themeId}
          bundledThemes={BUNDLED_THEMES}
          userThemes={userThemes}
          onSave={async (theme) => {
            const result = await saveUserTheme(theme)
            if (result.ok) {
              // Switch the live theme to the just-saved one so the
              // user immediately sees their work as the active theme.
              updateGlyphSettings({
                themeId: theme.id,
                themeAutoPair: undefined,
              })
              setThemeEditorState(null)
            }
            return result
          }}
          onDelete={async (slug) => {
            await deleteUserTheme(slug)
            setThemeEditorState(null)
          }}
          onClose={() => {
            console.info('[glyph themes] editor closed')
            setThemeEditorState(null)
            // Re-apply the persisted theme on cancel so any live-preview
            // overrides made during editing are reverted.
            applyTheme(
              glyphSettings.themeId,
              glyphSettings.themeAutoPair,
              glyphSettings.themeLightnessOffset,
              glyphSettings.appearance?.accentColor,
              userThemes
            )
          }}
        />
      )}
      {/* PR-polish: deep-link install confirmation. Rendered when
       *  pendingThemeInstall is set (by the onOpenUrl handler in the
       *  glyph:// deep-link effect). On confirm, kicks off the same
       *  importUserThemeFromUrl pipeline as the manual paste-URL path.
       *  On cancel, dismisses without any network read. */}
      {pendingThemeInstall && (
        <ThemeInstallConfirm
          fetchUrl={pendingThemeInstall.fetchUrl}
          triggerUrl={pendingThemeInstall.triggerUrl}
          onConfirm={() => {
            const { fetchUrl } = pendingThemeInstall
            console.info('[glyph themes] deep-link confirmed by user', {
              fetchUrl,
            })
            setPendingThemeInstall(null)
            importUserThemeFromUrl(fetchUrl).catch((e) => {
              console.warn('[glyph themes] deep-link import failed', e)
              alert(`Theme install failed: ${e.message ?? e}`)
            })
          }}
          onCancel={() => {
            console.info('[glyph themes] deep-link cancelled by user', {
              fetchUrl: pendingThemeInstall.fetchUrl,
            })
            setPendingThemeInstall(null)
          }}
        />
      )}
      {themePickerOpen && (
        <QuickPicker
          title={tr('modals:quickPicker.themeTitle')}
          options={[
            // Sentinel for OS-pref following. Distinct from any themeId so
            // the picker's `current` resolution can tell "user wants auto"
            // from "user picked a specific theme."
            {
              value: '__auto__',
              label: tr('modals:quickPicker.themeAutoLabel'),
              description: tr('modals:quickPicker.themeAutoDescription'),
            },
            // PR1a polish: labels resolved via i18n at render time.
            // The `tr` from useTranslation is multi-namespace and its
            // typed keys are a literal union - cast to a permissive
            // (string, opts) shape so resolveThemeLabel (which uses
            // dynamic theme.id values) typechecks. Runtime behavior is
            // identical: tr handles the `settings:` namespace prefix
            // resolveThemeLabel emits.
            ...BUNDLED_THEMES.map((theme) => ({
              value: theme.id,
              label:
                (theme.appearance === 'dark' ? '🌙 ' : '☀ ') +
                resolveThemeLabel(
                  theme,
                  tr as unknown as (
                    key: string,
                    options?: { defaultValue?: string }
                  ) => string
                ),
              description: `${
                theme.family.charAt(0).toUpperCase() + theme.family.slice(1)
              } · ${theme.appearance} · code: ${theme.codeMirrorThemeKey}`,
            })),
            // PR2: user themes appear at the bottom of the picker so
            // the bundled set stays the visual default. Description
            // carries the "yours" prefix so the user can tell their
            // own themes apart from the bundled set without color.
            ...userThemes.map((theme) => ({
              value: theme.id,
              label:
                (theme.appearance === 'dark' ? '🌙 ' : '☀ ') +
                resolveThemeLabel(
                  theme,
                  tr as unknown as (
                    key: string,
                    options?: { defaultValue?: string }
                  ) => string
                ),
              description: `Yours · ${theme.appearance} · code: ${theme.codeMirrorThemeKey}`,
            })),
          ]}
          // 'current' resolves: auto-pair set -> sentinel, else themeId.
          current={
            glyphSettings.themeAutoPair ? '__auto__' : glyphSettings.themeId
          }
          onSelect={(v) => {
            if (v === '__auto__') {
              updateGlyphSettings({
                themeId: FALLBACK_THEME_ID,
                themeAutoPair: { ...DEFAULT_THEME_AUTO_PAIR },
              })
            } else {
              updateGlyphSettings({
                themeId: v,
                themeAutoPair: undefined,
              })
            }
            setThemePickerOpen(false)
          }}
          onClose={() => setThemePickerOpen(false)}
        />
      )}
      {keybindingsModalOpen && (
        <KeybindingsModal onClose={() => setKeybindingsModalOpen(false)} />
      )}
      {statuslineModalOpen && (
        <StatuslineModal
          current={glyphSettings.statusBar}
          onChange={(next) => updateGlyphSettings({ statusBar: next })}
          onClose={() => setStatuslineModalOpen(false)}
        />
      )}
      {renameModalOpen && active && (
        <SessionRenameModal
          current={active.title}
          onSubmit={(next) => {
            const targetUid = active.uid
             
            console.info('[glyph rename] applying', { uid: targetUid, from: active.title, to: next })
            setSessions((prev) =>
              prev.map((s) =>
                s.uid === targetUid ? { ...s, title: next, manuallyRenamed: true } : s
              )
            )
            setRenameModalOpen(false)
          }}
          onClose={() => setRenameModalOpen(false)}
        />
      )}
      {hooksModalOpen && claudeHome && active && (
        <HooksModal
          claudeHome={claudeHome}
          onOpenSettings={(path) => {
             
            console.info('[glyph hooks] opening settings.json viewer', { path })
            setHooksModalOpen(false)
            setViewerState({ path, edit: true })
          }}
          onClose={() => setHooksModalOpen(false)}
        />
      )}
      {agentsEditorOpen && claudeHome && active && (
        <AgentsEditorModal
          claudeHome={claudeHome}
          liveAgents={globalInventory.agents}
          onOpenFile={(path) => {
             
            console.info('[glyph agents-editor] opening agent file', { path })
            setAgentsEditorOpen(false)
            setViewerState({ path, edit: true })
          }}
          onCreateNew={() => {
             
            console.info('[glyph agents] launching CreateAgentModal')
            setAgentsEditorOpen(false)
            setCreateAgentOpen(true)
          }}
          onClose={() => setAgentsEditorOpen(false)}
        />
      )}
      {createAgentOpen && claudeHome && active && (
        <CreateAgentModal
          claudeHome={claudeHome}
          onCreated={(path) => {
            const sessionUid = active.uid
             
            console.info('[glyph agent-create] created', { path })
            setCreateAgentOpen(false)
            addNotice(
              sessionUid,
              i18n.t('chrome:notices2.agentCreated', { path })
            )
            setViewerState({ path, edit: true })
          }}
          onClose={() => setCreateAgentOpen(false)}
        />
      )}
      {skillsEditorOpen && claudeHome && active && (
        <SkillsEditorModal
          claudeHome={claudeHome}
          onOpenFile={(path) => {
             
            console.info('[glyph skills-editor] opening skill file', { path })
            setSkillsEditorOpen(false)
            setViewerState({ path, edit: true })
          }}
          onClose={() => setSkillsEditorOpen(false)}
        />
      )}
      {pluginsModalOpen && claudeHome && active && (
        <PluginsModal
          claudeHome={claudeHome}
          onOpenFile={(path) => {
             
            console.info('[glyph plugin] opening plugin file', { path })
            setPluginsModalOpen(false)
            setViewerState({ path, edit: true })
          }}
          onRevealFolder={(path) => {
             
            console.info('[glyph plugin] reveal folder in OS', { path })
            invoke('reveal_in_file_manager', { path, select: false }).catch((e) => {
               
              console.error('[glyph plugin] reveal_in_file_manager failed:', e)
            })
          }}
          onClose={() => setPluginsModalOpen(false)}
        />
      )}
      {resumePickerOpen && (
        <ResumePickerModal
          archived={archivedSessions}
          onResume={(entry) => {
             
            console.info('[glyph resume] applying', {
              uid: entry.uid,
              claudeSessionId: entry.claudeSessionId,
              messages: entry.messages.length,
            })
            // Create a new tab seeded with the archived session's
            // claudeSessionId + message history, so the user sees the
            // conversation visually AND the next outgoing message
            // resumes claude's session via --resume <id>.
            const fresh: Session = {
              ...newSession(sessionCounter.current + 1),
              title: entry.title,
              claudeSessionId: entry.claudeSessionId,
              messages: entry.messages.map((m) => ({ ...m, pending: false })),
              totalCost: entry.totalCost,
              totalTokens: entry.totalTokens,
              model: entry.model,
              selectedModel: entry.selectedModel,
              permissionMode: entry.permissionMode,
              effort: entry.effort,
              goal: entry.goal,
              addedDirs: entry.addedDirs,
              slashCommands: entry.slashCommands,
              skills: entry.skills,
              agents: entry.agents,
              plugins: entry.plugins,
              mcpServers: entry.mcpServers,
            }
            sessionCounter.current += 1
            setSessions((prev) => [...prev, fresh])
            setActiveUid(fresh.uid)
            // Remove the entry from archive - it's "live" again under
            // the new tab. If the user closes that tab later, it gets
            // re-archived.
            setArchivedSessions((arch) => arch.filter((a) => a.uid !== entry.uid))
            setResumePickerOpen(false)
            addNotice(
              fresh.uid,
              i18n.t('chrome:notices2.resumeReplayed', { shortId: entry.claudeSessionId?.slice(0, 8) ?? '-' })
            )
          }}
          onForget={(uid) => {
             
            console.info('[glyph resume] forgetting archived entry', { uid })
            setArchivedSessions((arch) => arch.filter((a) => a.uid !== uid))
          }}
          onResumeClaude={(entry) => {
             
            console.info('[glyph resume] applying claude-native', {
              sessionId: entry.sessionId,
              cwd: entry.cwd,
            })
            // Glyph has no message history for this session - only claude
            // does, server-side. Create an empty tab with the sessionId
            // set so --resume on the next message brings claude's context
            // back. The user knows what to expect from the modal's hint.
            const fresh: Session = {
              ...newSession(sessionCounter.current + 1),
              title:
                entry.cwd?.split(/[\\/]/).filter(Boolean).pop() ??
                `claude ${entry.sessionId?.slice(0, 8) ?? ''}`.trim(),
              claudeSessionId: entry.sessionId,
            }
            sessionCounter.current += 1
            setSessions((prev) => [...prev, fresh])
            setActiveUid(fresh.uid)
            setResumePickerOpen(false)
            addNotice(
              fresh.uid,
              i18n.t('chrome:notices2.resumeClaudeNative', { shortId: entry.sessionId?.slice(0, 8) ?? '-' })
            )
          }}
          onClose={() => setResumePickerOpen(false)}
        />
      )}
      {branchPickerOpen && active && cwd && (
        <BranchPickerModal
          cwd={cwd}
          onCheckout={(branch) => {
            const sessionUid = active.uid
             
            console.info('[glyph branch] onCheckout dispatched', { branch })
            setBranchPickerOpen(false)
            ;(async () => {
              try {
                 
                console.info('[glyph backend] invoke glyph_git_checkout', { cwd, branch })
                const result = await invoke<{
                  stdout: string
                  stderr: string
                  exit_code: number
                  command: string
                }>('glyph_git_checkout', { cwd, branch })
                 
                console.info('[glyph backend] glyph_git_checkout result', {
                  exit_code: result.exit_code,
                  stdout_len: result.stdout.length,
                  stderr_len: result.stderr.length,
                })
                // Render the checkout's output as a Pattern B diff-style
                // card so the user sees the exact git output. We reuse
                // DiffBubble even though this isn't a diff per se - it
                // already handles "stdout + exit code + copy button" and
                // gracefully renders empty stdout (which is the success
                // case for git checkout).
                setSessions((prev) =>
                  prev.map((s) =>
                    s.uid !== sessionUid
                      ? s
                      : {
                          ...s,
                          messages: [
                            ...s.messages,
                            {
                              id: crypto.randomUUID(),
                              role: 'diff' as Role,
                              text: result.stdout || result.stderr,
                              diff: {
                                command: result.command,
                                output: (result.stdout + (result.stderr ? `\n${result.stderr}` : '')).trim(),
                                exitCode: result.exit_code,
                              },
                            },
                          ],
                        }
                  )
                )
              } catch (e) {
                 
                console.error('[glyph branch] glyph_git_checkout failed:', e)
                addNotice(sessionUid, i18n.t('chrome:notices.branchCheckoutFailed', { error: String(e) }))
              }
            })()
          }}
          onClose={() => setBranchPickerOpen(false)}
        />
      )}
      {goalModalOpen && active && (
        <GoalModal
          current={active.goal}
          onSubmit={(next) => {
            const targetUid = active.uid
             
            console.info('[glyph goal] applying', { uid: targetUid, from: active.goal, to: next })
            setSessions((prev) =>
              prev.map((s) => (s.uid === targetUid ? { ...s, goal: next } : s))
            )
            setGoalModalOpen(false)
            if (next) {
              addNotice(targetUid, i18n.t('chrome:notices.goalUpdated', { goal: next }))
            } else {
              addNotice(targetUid, i18n.t('chrome:notices.goalCleared'))
            }
          }}
          onClose={() => setGoalModalOpen(false)}
        />
      )}
      {initModalOpen && active && cwd && (
        <InitModal
          cwd={cwd}
          defaultProjectName={cwd.split(/[\\/]/).filter(Boolean).pop() ?? 'project'}
          onClose={() => setInitModalOpen(false)}
          onSuccess={(claudeMdPath) => {
            setInitModalOpen(false)
            addNotice(
              active.uid,
              `✓ CLAUDE.md created at ${claudeMdPath}. Use /memory to edit it later.`
            )
            setViewerState({ path: claudeMdPath, edit: false })
          }}
        />
      )}
      {accountModalOpen && (() => {
        // v0.6: usage is scoped to the active session's account. Filter
        // both open sessions AND archived sessions by accountId, sum
        // cost + tokens, count entries. activeAccountId comes from the
        // currently-focused session; null when no session or the
        // session has no accountId yet.
        const activeAccountId = active?.accountId ?? null
        const matchesAccount = (s: Session) =>
          activeAccountId != null && s.accountId === activeAccountId
        const scoped: Session[] = [
          ...sessions.filter(matchesAccount),
          ...archivedSessions.filter(matchesAccount),
        ]
        const accountCost = scoped.reduce((acc, s) => acc + (s.totalCost ?? 0), 0)
        const accountTokens = scoped.reduce(
          (acc, s) => ({
            input: acc.input + (s.totalTokens?.input ?? 0),
            output: acc.output + (s.totalTokens?.output ?? 0),
            cacheRead: acc.cacheRead + (s.totalTokens?.cacheRead ?? 0),
            cacheCreation: acc.cacheCreation + (s.totalTokens?.cacheCreation ?? 0),
          }),
          { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
        )
        return (
          <AccountModal
            onClose={() => setAccountModalOpen(false)}
            activeAccountId={activeAccountId}
            accounts={accountsFile?.accounts ?? []}
            accountCost={accountCost}
            accountTokens={accountTokens}
            accountSessionCount={scoped.length}
            onOpenAccountsSettings={() => {
              setAccountModalOpen(false)
              setSettingsInitialCategory('accounts')
              setShowSettings(true)
            }}
          />
        )
      })()}
      {aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}
      <ContextMenuShell
        state={contextMenu}
        dir={i18n.dir()}
        onClose={() => setContextMenu(null)}
      />
      {viewerState && (
        <FileViewerModal
          path={viewerState.path}
          initialEdit={viewerState.edit}
          onClose={() => setViewerState(null)}
          codeViewer={glyphSettings.codeViewer ?? DEFAULT_CODE_VIEWER}
          resolvedTheme={resolvedTheme}
          activeCodeMirrorThemeKey={
            findThemeInCatalog(
              resolveThemeId(glyphSettings.themeId, glyphSettings.themeAutoPair),
              userThemes
            )?.codeMirrorThemeKey
          }
        />
      )}
      {/* File-tree context menu is now NATIVE - built and popped
          imperatively inside `showFileTreeContextMenu` above. No HTML
          render needed; the menu's lifecycle is owned by the OS. */}
      {/* Workspace pill menu is now NATIVE - see StatusBar's
          onWorkspaceContextMenu wiring above. No HTML render here. */}
      {/* Tab context menu is now a native OS popup - built and shown
          imperatively in the TabStrip's onContextMenu handler via Tauri's
          Menu API so it can extend past the WebView's bounds when right-
          clicked near a window edge. No render block here. */}
      {commandPaletteOpen && (
        <CommandPalette
          items={paletteItems}
          onPick={(item) => {
            setCommandPaletteOpen(false)
            // Dispatch the picked command exactly like the in-composer
            // palette would. handleSlashAction returns true for Glyph-
            // native handlers; anything else falls through to fireSend
            // so claude can interpret user-installed skills / plugin
            // commands / unknown built-ins.
            const handled = handleSlashAction(item.value, '')
            if (!handled && active) {
               
              console.info('[glyph cmdk] not handled locally - forwarding to claude as /cmd', {
                value: item.value,
              })
              const send = fireSendRef.current
              if (send) {
                void send(active, `/${item.value}`, [])
              }
            }
          }}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}
      {sessionSwitcherOpen && (
        <SessionSwitcher
          items={[
            ...sessions.map<SessionSwitcherItem>((s) => ({
              uid: s.uid,
              title: s.title,
              kind: 'open' as const,
              subtitle: `${s.messages.length} msg · ${s.model}`,
              source: s,
            })),
            ...archivedSessions
              .slice()
              .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0))
              .map<SessionSwitcherItem>((s) => ({
                uid: s.uid,
                title: s.title,
                kind: 'archived' as const,
                subtitle: formatHebrewDate(s.archivedAt ?? null),
                source: s,
              })),
          ]}
          onPick={(item) => {
            setSessionSwitcherOpen(false)
            if (item.kind === 'open') {
               
              console.info('[glyph cmdp] jumping to open tab', { uid: item.uid })
              setActiveUid(item.uid)
              return
            }
            // Archived → reopen exactly like Ctrl+Shift+T, but for the
            // specific entry the user chose.
             
            console.info('[glyph cmdp] reopening archived', {
              uid: item.uid,
              title: item.title,
            })
            const entry = item.source
            sessionCounter.current += 1
            const fresh: Session = {
              ...newSession(sessionCounter.current),
              title: entry.title,
              claudeSessionId: entry.claudeSessionId,
              messages: entry.messages.map((m) => ({ ...m, pending: false })),
              totalCost: entry.totalCost,
              totalTokens: entry.totalTokens,
              model: entry.model,
              selectedModel: entry.selectedModel,
              permissionMode: entry.permissionMode,
              effort: entry.effort,
              color: entry.color,
              goal: entry.goal,
              addedDirs: entry.addedDirs,
              slashCommands: entry.slashCommands,
              skills: entry.skills,
              agents: entry.agents,
              plugins: entry.plugins,
              mcpServers: entry.mcpServers,
            }
            setSessions((prev) => [...prev, fresh])
            setActiveUid(fresh.uid)
            setArchivedSessions((arch) => arch.filter((a) => a.uid !== entry.uid))
          }}
          onClose={() => setSessionSwitcherOpen(false)}
        />
      )}
      {tabColorPickerUid && (() => {
        const target = sessions.find((s) => s.uid === tabColorPickerUid)
        if (!target) return null
        return (
          <ColorPickerModal
            title={i18n.t('modals:colorPicker.tabColorTitle', { title: target.title })}
            current={target.color ?? null}
            onSelect={(color) => {
               
              console.info('[glyph tabstrip] applying color', { uid: target.uid, color })
              setSessions((prev) =>
                prev.map((s) => (s.uid === target.uid ? { ...s, color } : s))
              )
              setTabColorPickerUid(null)
            }}
            onClose={() => setTabColorPickerUid(null)}
          />
        )
      })()}
    </div>
  )
}

export default App
