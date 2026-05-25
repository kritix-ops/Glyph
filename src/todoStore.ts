// Per-session todo data model and pure helpers.
//
// _plans/2026-05-26-todos.md — PR1 (data layer).
//
// This file is INTENTIONALLY pure and dependency-free. Everything is
// a value transform on `GlyphTodoList`. PR2 wires these helpers to
// MCP tool calls from the Rust side, and PR3 wires them to React
// state in App.tsx. Keeping the data shape and the merge rules in
// one file means PR3's UI and PR4's parser can both consume the
// exact same primitives — no two-source-of-truth drift.
//
// IDs use `crypto.randomUUID()` (already used elsewhere in Glyph for
// attachment uids and the like) so we don't introduce a new dep.

// ───────────────────────── types ─────────────────────────

export type GlyphTodoStatus = 'pending' | 'in_progress' | 'completed' | 'failed'

// Who put this row on the list. Used by the reconciliation rules in
// `mergeMcpUpdate` so manual rows survive across model writes and
// parser-sourced rows get blown away when MCP takes over.
export type GlyphTodoSource = 'mcp' | 'parsed' | 'manual'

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
  // Most recent source that "owned" the list. Once this becomes
  // 'mcp', the parser fallback (PR4) is suppressed for the rest of
  // the session — the model is in charge.
  authoritativeSource: GlyphTodoSource | null
  lastModelTouchAt: number | null
}

// ───────────────────────── constants ─────────────────────────

// Safety caps, also enforced by the MCP tool input validators in PR2.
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
// React state (PR3) or persistence (existing save_sessions handles
// it transparently because GlyphTodoList is just a serializable
// field on Session).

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
  // Resets the authoritative source too so the parser fallback (PR4)
  // can re-engage on the next assistant message. Match the "Clear
  // list" button in PR3.
  return {
    ...list,
    items: [],
    authoritativeSource: null,
    lastModelTouchAt: null,
  }
}

// ───────────────────────── MCP merge ─────────────────────────
// Called from PR2 when the model fires `glyph_todo_set`. Strategy:
//   * The model's list is the new source of truth for MCP-sourced
//     rows.
//   * Manual rows the user added survive by best-effort content match
//     (keeps stable IDs and surfaces them alongside the model's
//     plan).
//   * Parsed rows from PR4 are dropped — MCP outranks them.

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

// ───────────────────────── parser fallback (PR4) ─────────────────────────
//
// When the model doesn't call `glyph_todo_set` (e.g. it forgets the
// nudge, or the user turned the system-prompt nudge off) but writes a
// task-shaped checklist in prose, surface it anyway by parsing the
// assistant message. Two strength tiers reduce false positives:
//
//   * STRONG markers (markdown checkboxes, ✓/✗/→ leading icons): a
//     single line is enough — these are unambiguous "this is a todo"
//     signals.
//   * WEAK markers (plain numbered lines `1. X`): need 3+ in the
//     message to qualify, AND zero strong markers (mixing both
//     defaults to "strong won, parse all").
//
// Reconciliation:
//   * If the list already has `authoritativeSource === 'mcp'`, the
//     parser is suppressed for the rest of the session.
//   * Otherwise the parser REPLACES all `source: 'parsed'` rows in
//     the list and PRESERVES `source: 'manual'` rows. Each new
//     parser run is a fresh snapshot of the latest assistant message.

interface ParserMatch {
  status: GlyphTodoStatus
  content: string
  strength: 'strong' | 'weak'
}

// Pattern table. Ordering matters — first match wins per line. The
// regex `(.+)` capture must always be group 1 = the row's content.
const PARSER_PATTERNS: Array<{
  re: RegExp
  status: GlyphTodoStatus
  strength: 'strong' | 'weak'
}> = [
  // Markdown checkboxes (`- [ ]`, `* [ ]`, with optional indent).
  { re: /^\s*[-*]\s+\[\s\]\s+(.+)$/, status: 'pending', strength: 'strong' },
  { re: /^\s*[-*]\s+\[[xX]\]\s+(.+)$/, status: 'completed', strength: 'strong' },
  { re: /^\s*[-*]\s+\[[-~]\]\s+(.+)$/, status: 'in_progress', strength: 'strong' },
  // Naked checkboxes ("[ ] X" with no bullet prefix).
  { re: /^\s*\[\s\]\s+(.+)$/, status: 'pending', strength: 'strong' },
  { re: /^\s*\[[xX]\]\s+(.+)$/, status: 'completed', strength: 'strong' },
  { re: /^\s*\[[-~]\]\s+(.+)$/, status: 'in_progress', strength: 'strong' },
  // Status-icon leading characters. Each is a distinct emoji/glyph
  // claude reaches for in checklist-style summaries.
  { re: /^\s*[✓✔☑]\s+(.+)$/u, status: 'completed', strength: 'strong' },
  { re: /^\s*✅\s+(.+)$/u, status: 'completed', strength: 'strong' },
  { re: /^\s*[✗✘☒]\s+(.+)$/u, status: 'failed', strength: 'strong' },
  { re: /^\s*❌\s+(.+)$/u, status: 'failed', strength: 'strong' },
  { re: /^\s*[→▶➤]\s+(.+)$/u, status: 'in_progress', strength: 'strong' },
  // Numbered list (weak — needs ≥3 same-shape lines + no strong markers).
  { re: /^\s*\d+\.\s+(.+)$/, status: 'pending', strength: 'weak' },
]

function parseLineToMatch(line: string): ParserMatch | null {
  for (const { re, status, strength } of PARSER_PATTERNS) {
    const m = re.exec(line)
    if (m) {
      const content = m[1].trim()
      if (!content) return null
      return { status, content, strength }
    }
  }
  return null
}

export interface ParsedTodoItem {
  content: string
  status: GlyphTodoStatus
}

// Pure parser. Walks the message line by line and returns the items
// it found, OR an empty array if the message doesn't cross the
// confidence threshold. Caller decides whether to apply via
// `applyParserUpdate`.
export function parseTodosFromAssistantMessage(text: string): ParsedTodoItem[] {
  if (!text || text.length === 0) return []
  const lines = text.split('\n')
  const matches: ParserMatch[] = []
  for (const line of lines) {
    const m = parseLineToMatch(line)
    if (m) matches.push(m)
  }
  if (matches.length === 0) return []
  const hasStrong = matches.some((m) => m.strength === 'strong')
  if (!hasStrong && matches.length < 3) {
    // Single "1. X" line — looks like a numbered prose detail, not a
    // checklist. Skip to avoid false positives.
    return []
  }
  return matches.map(({ status, content }) => ({ status, content }))
}

// Merge a fresh parser snapshot into the list. Strategy:
//   * If MCP has ever owned the list, no-op (MCP wins, plan rule #1).
//   * Drop all existing parsed rows.
//   * Add the fresh parsed rows at the front (matches the model's
//     authoring order, which mirrors how the user reads down the
//     message).
//   * Keep manual rows at the tail so the user's notes survive
//     across model writes.
//   * `authoritativeSource` flips to 'parsed' the first time we
//     surface anything; clears back to null if a parse yields no
//     items (after the user clears).
export function applyParserUpdate(
  list: GlyphTodoList,
  parsedItems: ParsedTodoItem[],
): GlyphTodoList {
  if (list.authoritativeSource === 'mcp') return list
  const survivors = list.items.filter((t) => t.source !== 'parsed')
  if (parsedItems.length === 0) {
    // Empty parse: drop any existing parsed rows. Manual rows stay.
    if (survivors.length === list.items.length) return list
    return {
      ...list,
      items: survivors,
      // No parsed items remaining; if manual rows still exist keep
      // 'manual' as the auth source, otherwise null it out.
      authoritativeSource: survivors.length > 0 ? 'manual' : null,
    }
  }
  const now = Date.now()
  const newParsedRows: GlyphTodo[] = parsedItems
    .slice(0, TODO_MAX_ITEMS)
    .map((p) => ({
      id: makeId(),
      content: clampContent(p.content),
      status: p.status,
      source: 'parsed' as const,
      createdAt: now,
      updatedAt: now,
    }))
  return {
    ...list,
    items: [...newParsedRows, ...survivors],
    authoritativeSource: 'parsed',
  }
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
