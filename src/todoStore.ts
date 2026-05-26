// Per-session todo data model and pure helpers.
//
// _plans/2026-05-26-todos.md — PR1 (data layer).
// _plans/2026-05-27-todos-mcp-only.md — parser removed; MCP-only.
//
// This file is INTENTIONALLY pure and dependency-free. Everything is
// a value transform on `GlyphTodoList`. The MCP merge helpers below
// are wired to Tauri events from mcp.rs in App.tsx; the manual CRUD
// helpers are wired to TasksSection actions in the right sidebar.
//
// IDs use `crypto.randomUUID()` (already used elsewhere in Glyph for
// attachment uids and the like) so we don't introduce a new dep.

// ───────────────────────── types ─────────────────────────

export type GlyphTodoStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

// Who put this row on the list. Used by `mergeMcpUpdate` so manual
// rows survive across model writes.
export type GlyphTodoSource = 'mcp' | 'manual'

export interface GlyphTodo {
  id: string                       // stable across edits, generated client-side
  content: string                  // imperative, shown while pending / completed
  activeForm?: string              // present-continuous, shown while in_progress
  status: GlyphTodoStatus
  source: GlyphTodoSource
  createdAt: number                // ms epoch
  updatedAt: number
}

export interface GlyphTodoList {
  sessionUid: string
  items: GlyphTodo[]
  // Most recent source that "owned" the list. Tracks whether the
  // model has ever recorded items so the UI can surface a hint when
  // useful. Pure bookkeeping; no behavioural gate hangs off it now
  // that the parser is gone.
  authoritativeSource: GlyphTodoSource | null
  lastModelTouchAt: number | null
}

// ───────────────────────── constants ─────────────────────────

// Safety caps, also enforced by the MCP tool input validators in mcp.rs.
// 50 rows is well past any realistic working list; 500 chars is more
// than a sentence and well under anything that'd hurt the UI.
export const TODO_MAX_ITEMS = 50
export const TODO_MAX_CONTENT_LEN = 500
export const TODO_MAX_ACTIVEFORM_LEN = 500

// ───────────────────────── factories ─────────────────────────

export function createEmptyList(sessionUid: string): GlyphTodoList {
  return {
    sessionUid,
    items: [],
    authoritativeSource: null,
    lastModelTouchAt: null,
  }
}

// Migrate persisted lists that may carry legacy `source: 'parsed'`
// rows (from before _plans/2026-05-27-todos-mcp-only.md). Promotes
// them to `'manual'` so the user keeps everything visible and can
// edit / delete them like any other manual row. Idempotent — lists
// without legacy rows pass through unchanged.
export function migrateLegacyParsedSource(
  list: GlyphTodoList | null | undefined,
): GlyphTodoList | null {
  if (!list) return list ?? null
  let touched = false
  const items = list.items.map((t) => {
    const src = t.source as GlyphTodoSource | 'parsed'
    if (src === 'parsed') {
      touched = true
      return { ...t, source: 'manual' as const }
    }
    return t
  })
  const auth = list.authoritativeSource as GlyphTodoSource | 'parsed' | null
  const nextAuth: GlyphTodoSource | null =
    auth === 'parsed' ? 'manual' : (auth ?? null)
  if (!touched && nextAuth === list.authoritativeSource) return list
  return { ...list, items, authoritativeSource: nextAuth }
}

// Use the browser's stable UUID generator; matches the pattern Glyph
// uses for attachment uids and other client-side IDs.
function makeId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  // Defensive fallback so a test-runner without webcrypto doesn't
  // crash. Real Glyph always has crypto.randomUUID (WebView2).
  return `todo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

// ───────────────────────── pure mutators ─────────────────────────
// Each returns a new list. Callers should pass the result back into
// React state or persistence (existing save_sessions handles it
// transparently because GlyphTodoList is just a serializable field
// on Session).

export function addTodo(
  list: GlyphTodoList,
  partial: {
    content: string
    activeForm?: string
    status?: GlyphTodoStatus
    source?: GlyphTodoSource
  },
): GlyphTodoList {
  if (list.items.length >= TODO_MAX_ITEMS) {
    // Silently cap. Caller (UI) should disable the "+ Add" button at
    // the cap and surface a tooltip; this is the defense-in-depth
    // layer in case it slips past.
    return list
  }
  const now = Date.now()
  const next: GlyphTodo = {
    id: makeId(),
    content: clampContent(partial.content),
    activeForm: partial.activeForm
      ? clampActiveForm(partial.activeForm)
      : undefined,
    status: partial.status ?? 'pending',
    source: partial.source ?? 'manual',
    createdAt: now,
    updatedAt: now,
  }
  return {
    ...list,
    items: [...list.items, next],
    authoritativeSource: list.authoritativeSource ?? next.source,
  }
}

export function updateStatus(
  list: GlyphTodoList,
  id: string,
  status: GlyphTodoStatus,
): GlyphTodoList {
  const now = Date.now()
  let touched = false
  const items = list.items.map((t) => {
    if (t.id !== id) return t
    if (t.status === status) return t
    touched = true
    return { ...t, status, updatedAt: now }
  })
  if (!touched) return list
  return { ...list, items }
}

export function editContent(
  list: GlyphTodoList,
  id: string,
  fields: { content?: string; activeForm?: string },
): GlyphTodoList {
  const now = Date.now()
  let touched = false
  const items = list.items.map((t) => {
    if (t.id !== id) return t
    const nextContent =
      fields.content !== undefined ? clampContent(fields.content) : t.content
    const nextActiveForm =
      fields.activeForm !== undefined
        ? clampActiveForm(fields.activeForm)
        : t.activeForm
    if (nextContent === t.content && nextActiveForm === t.activeForm) {
      return t
    }
    touched = true
    return {
      ...t,
      content: nextContent,
      activeForm: nextActiveForm,
      updatedAt: now,
    }
  })
  if (!touched) return list
  return { ...list, items }
}

export function deleteTodo(list: GlyphTodoList, id: string): GlyphTodoList {
  const items = list.items.filter((t) => t.id !== id)
  if (items.length === list.items.length) return list
  return { ...list, items }
}

export function reorderTodos(
  list: GlyphTodoList,
  orderedIds: string[],
): GlyphTodoList {
  // Build a new array in the requested order; rows not mentioned in
  // `orderedIds` fall through at the tail in their original order.
  // Defensive against stale UIs that race a delete and a reorder.
  const byId = new Map(list.items.map((t) => [t.id, t]))
  const seen = new Set<string>()
  const ordered: GlyphTodo[] = []
  for (const id of orderedIds) {
    const t = byId.get(id)
    if (t && !seen.has(id)) {
      ordered.push(t)
      seen.add(id)
    }
  }
  for (const t of list.items) {
    if (!seen.has(t.id)) ordered.push(t)
  }
  return { ...list, items: ordered }
}

export function clearAll(list: GlyphTodoList): GlyphTodoList {
  return {
    ...list,
    items: [],
    authoritativeSource: null,
    lastModelTouchAt: null,
  }
}

// ───────────────────────── MCP merge ─────────────────────────
// Called when the model fires `glyph_todo_set`. Strategy:
//   * The model's list is the new source of truth for MCP-sourced rows.
//   * Manual rows the user added survive by best-effort content match
//     (keeps stable IDs and surfaces them alongside the model's plan).

export function mergeMcpUpdate(
  list: GlyphTodoList,
  modelItems: Array<{
    content: string
    activeForm?: string
    status?: GlyphTodoStatus
  }>,
): GlyphTodoList {
  const now = Date.now()
  const manualSurvivors = list.items.filter((t) => t.source === 'manual')
  // Index manual rows by trimmed content so the model writing the
  // same task name stitches over the existing manual row instead of
  // duplicating it.
  const manualByContent = new Map<string, GlyphTodo>()
  for (const m of manualSurvivors) {
    manualByContent.set(normalizeForMatch(m.content), m)
  }
  const capped = modelItems.slice(0, TODO_MAX_ITEMS)
  const mcpRows: GlyphTodo[] = capped.map((m) => {
    const key = normalizeForMatch(m.content)
    const matchedManual = manualByContent.get(key)
    if (matchedManual) {
      manualByContent.delete(key)
      // Promote the manual row to MCP source, but keep the original
      // ID so the UI doesn't lose its place during a status flip.
      return {
        ...matchedManual,
        content: clampContent(m.content),
        activeForm: m.activeForm ? clampActiveForm(m.activeForm) : undefined,
        status: m.status ?? matchedManual.status,
        source: 'mcp',
        updatedAt: now,
      }
    }
    return {
      id: makeId(),
      content: clampContent(m.content),
      activeForm: m.activeForm ? clampActiveForm(m.activeForm) : undefined,
      status: m.status ?? 'pending',
      source: 'mcp',
      createdAt: now,
      updatedAt: now,
    }
  })
  // Any manual rows the model didn't reference stay at the tail —
  // user's notes outside the model's plan still surface.
  const danglingManual = Array.from(manualByContent.values())
  return {
    ...list,
    items: [...mcpRows, ...danglingManual],
    authoritativeSource: 'mcp',
    lastModelTouchAt: now,
  }
}

// MCP also exposes a one-row status flip via `glyph_todo_update_status`.
// Pure wrapper around `updateStatus` plus authoritativeSource bookkeeping.
export function applyMcpStatusUpdate(
  list: GlyphTodoList,
  id: string,
  status: GlyphTodoStatus,
): GlyphTodoList {
  const after = updateStatus(list, id, status)
  if (after === list) return list
  return { ...after, authoritativeSource: 'mcp', lastModelTouchAt: Date.now() }
}

// ───────────────────────── internals ─────────────────────────

function clampContent(s: string): string {
  return s.slice(0, TODO_MAX_CONTENT_LEN)
}
function clampActiveForm(s: string): string {
  return s.slice(0, TODO_MAX_ACTIVEFORM_LEN)
}

// Loose match: trim, lowercase, collapse runs of whitespace. Picks up
// "Run tests" === "  run   tests " without being too aggressive.
function normalizeForMatch(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}
