// In-session search engine.
//
// Pure functions: normalize a text against search opts (lowercasing, Hebrew
// nikud-stripping), compile a query into a Unicode-aware RegExp, and walk a
// session's messages to produce an ordered list of matches.
//
// The engine deliberately does NOT import ChatMessage from App.tsx - it
// accepts a minimal MessageLike shape so the engine stays a leaf module
// (no cycles, trivially testable).
//
// Plan: _plans/2026-05-16-in-session-search.md.

// Hebrew combining marks: nikud + te'amim + meteg + etc.
// U+0591..U+05C7 covers all the Hebrew points the dictionary forms drop.
const NIKUD_RE = /[֑-ׇ]/

// Per-scan wall-clock budget. A regex DoS pattern (e.g. `(a+)+b` against
// 200 KB of shell stdout) is aborted past this point so the UI never
// freezes more than this many ms.
const SCAN_BUDGET_MS = 250

// Per-block budget. A single pathological block (one tool's output) can't
// dominate the whole scan.
const PER_BLOCK_BUDGET_MS = 100

// Hard ceiling on total matches. Past this we stop scanning and signal
// "too-many"; the UI can prompt the user to narrow the query.
const MAX_MATCHES = 10_000

// Per-block size cap. We slice each field to this many chars before
// scanning. Real session blocks (a single shell stdout) almost never
// exceed this; the cap exists to bound worst-case scan time.
const MAX_BLOCK_CHARS = 200_000

export type SearchField =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'notice'
  | 'tool.name'
  | 'tool.input'
  | 'tool.output'
  | 'diff.command'
  | 'diff.output'
  | 'shell.command'
  | 'shell.stdout'
  | 'shell.stderr'
  | 'attachment.name'

export interface SearchOpts {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  nikudInsensitive: boolean
}

export const DEFAULT_OPTS: SearchOpts = {
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  nikudInsensitive: true,
}

// Minimal message shape the engine consumes. ChatMessage in App.tsx is
// structurally compatible - we only read these fields.
export interface MessageLike {
  id: string
  role: string
  text: string
  attachments?: Array<{ name?: string; uid?: string }>
  tool?: { name: string; input: Record<string, unknown>; status: string }
  diff?: { command: string; output: string }
  shell?: { command: string; stdout: string; stderr: string }
}

export interface Match {
  messageId: string
  field: SearchField
  // Indices within the field's ORIGINAL (unnormalized) text.
  start: number
  end: number
  // The slice of original text the regex matched. Useful for the peek
  // dropdown's snippet rendering - saves callers from re-slicing.
  matched: string
  // The full source text of this field, sliced to MAX_BLOCK_CHARS. The
  // snippet renderer uses this to render context around the match.
  sourceText: string
  // Global index across the whole session, document order. The find bar's
  // "3 / 47" counter uses this. Stable for a given (messages, opts, query).
  globalIndex: number
  // Index within (messageId, field). The bubble renderers use this as the
  // <mark>'s data-local-index so scroll-into-view can target a specific
  // match. The rehype plugin and the engine number identically by walking
  // text in the same order, so an active match in the engine maps to the
  // Nth <mark> the plugin produces for the same (message, field).
  localIndex: number
}

export interface CompiledPattern {
  regex: RegExp | null
  error: string | null
}

export type ScanStatus = 'ok' | 'too-slow' | 'too-many' | 'no-query' | 'invalid'

export interface ScanResult {
  matches: Match[]
  status: ScanStatus
  error: string | null
  durationMs: number
}

// Strip nikud + (optionally) lowercase, while building an index map from
// normalized-position -> original-position. After matching against the
// normalized string, the map translates RegExp match indices back to the
// original text so highlight spans land on the right characters.
//
// indexMap[i] = originalIndex of normalized character i.
// indexMap has length normalized.length + 1; the final entry is the
// original text length, so callers can use indexMap[match.end] as the
// exclusive end in original coordinates.
export function normalizeText(
  text: string,
  opts: SearchOpts
): { normalized: string; indexMap: Uint32Array } {
  // Pre-size buffers to text.length - we only ever drop chars, never add.
  const map = new Uint32Array(text.length + 1)
  let outLen = 0
  let normalized = ''
  // Avoid string-builder-per-char overhead: accumulate, then assign once.
  const buf: string[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    // Fast path for ASCII non-letters.
    if (opts.nikudInsensitive && ch >= 0x0591 && ch <= 0x05c7) continue
    const c = text[i]
    const emitted = opts.caseSensitive ? c : c.toLowerCase()
    for (let j = 0; j < emitted.length; j++) {
      buf.push(emitted[j])
      map[outLen++] = i
    }
  }
  map[outLen] = text.length
  normalized = buf.join('')
  // Trim the index map to the exact normalized length + 1. A subarray
  // share the underlying buffer, no copy.
  const trimmed = map.subarray(0, outLen + 1)
  return { normalized, indexMap: trimmed }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Build the RegExp from the user's query.
//
// Important: case-insensitivity and nikud-insensitivity are handled in
// NORMALIZATION (above), NOT in regex flags. The reason: we need an
// indexMap from normalized indices back to original indices, and adding
// regex flags to the source side breaks that mapping.
//
// For regex mode we DO use the `i` flag because the user's pattern is
// opaque - we can't safely lowercase a regex source.
export function compilePattern(query: string, opts: SearchOpts): CompiledPattern {
  if (!query) return { regex: null, error: null }
  let body: string
  if (opts.regex) {
    body = query
  } else {
    let q = query
    if (opts.nikudInsensitive) q = q.replace(NIKUD_RE, '')
    if (!opts.caseSensitive) q = q.toLowerCase()
    body = escapeRegex(q)
  }
  if (opts.wholeWord) {
    // `\b` only matches ASCII word boundaries - useless for Hebrew. We
    // approximate with Unicode lookarounds: a match must NOT be flanked
    // by another letter, digit, or underscore (any script).
    body = `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`
  }
  // 'g' = find-all, 'u' = Unicode-aware. 'i' only for regex mode (see above).
  const flags = opts.regex && !opts.caseSensitive ? 'giu' : 'gu'
  try {
    return { regex: new RegExp(body, flags), error: null }
  } catch (err) {
    return { regex: null, error: (err as Error).message }
  }
}

interface SearchBlock {
  field: SearchField
  text: string
}

// Build the list of typed search blocks for one message. The same field
// can appear multiple times (e.g. one attachment.name block per attachment).
// Order within a message: user/assistant/notice/thinking text first, then
// role-specific blobs (tool input/output, diff, shell), then attachments.
// This is the order matches will be numbered within a single message.
function buildBlocks(message: MessageLike): SearchBlock[] {
  const blocks: SearchBlock[] = []
  switch (message.role) {
    case 'user':
      if (message.text) blocks.push({ field: 'user', text: message.text })
      if (message.attachments) {
        for (const a of message.attachments) {
          if (a.name) blocks.push({ field: 'attachment.name', text: a.name })
        }
      }
      break
    case 'assistant':
      if (message.text) blocks.push({ field: 'assistant', text: message.text })
      break
    case 'thinking':
      // Only search thinking when caller asked; gated at the App level by
      // passing a filter, or by the bar's toggle. The engine itself always
      // scans - App can drop thinking matches if needed.
      if (message.text && message.text !== '__REDACTED__') {
        blocks.push({ field: 'thinking', text: message.text })
      }
      break
    case 'notice':
      if (message.text) blocks.push({ field: 'notice', text: message.text })
      break
    case 'tool':
      if (message.tool) {
        blocks.push({ field: 'tool.name', text: message.tool.name })
        try {
          // tool.input is a structured JSON-able object. Stringify so the
          // user can search for argument values (e.g. a file path inside a
          // Read call) the same way they'd search the visible UI.
          const inputText = JSON.stringify(message.tool.input, null, 2)
          if (inputText) blocks.push({ field: 'tool.input', text: inputText })
        } catch {
          // Non-fatal - tool.input might contain a circular reference. Skip.
        }
      }
      if (message.text) blocks.push({ field: 'tool.output', text: message.text })
      break
    case 'diff':
      if (message.diff) {
        if (message.diff.command) blocks.push({ field: 'diff.command', text: message.diff.command })
        if (message.diff.output) blocks.push({ field: 'diff.output', text: message.diff.output })
      }
      break
    case 'shell':
      if (message.shell) {
        if (message.shell.command) blocks.push({ field: 'shell.command', text: message.shell.command })
        if (message.shell.stdout) blocks.push({ field: 'shell.stdout', text: message.shell.stdout })
        if (message.shell.stderr) blocks.push({ field: 'shell.stderr', text: message.shell.stderr })
      }
      break
    default:
      // Unknown role - fall back to whatever text it carries.
      if (message.text) blocks.push({ field: 'assistant', text: message.text })
  }
  return blocks
}

// Run a compiled pattern across all messages in document order, returning
// an ordered match list bounded by SCAN_BUDGET_MS / MAX_MATCHES.
//
// Includes thinking-bubble matches by default. Callers that want to
// exclude them filter the result list (cheap: result-set is bounded).
export function findMatchesInSession(
  messages: MessageLike[],
  opts: SearchOpts,
  pattern: CompiledPattern
): ScanResult {
  const t0 = performance.now()
  if (pattern.error) {
    return {
      matches: [],
      status: 'invalid',
      error: pattern.error,
      durationMs: 0,
    }
  }
  if (!pattern.regex) {
    return { matches: [], status: 'no-query', error: null, durationMs: 0 }
  }
  const matches: Match[] = []
  let globalIndex = 0

  for (const message of messages) {
    if (performance.now() - t0 > SCAN_BUDGET_MS) {
      return {
        matches,
        status: 'too-slow',
        error: null,
        durationMs: performance.now() - t0,
      }
    }
    const blocks = buildBlocks(message)
    // Per (messageId, field) local counter - used for stable <mark>
    // data-local-index so the rehype plugin / bubble renderers can map
    // engine matches to rendered marks.
    const localCounters: Partial<Record<SearchField, number>> = {}
    for (const block of blocks) {
      const text =
        block.text.length > MAX_BLOCK_CHARS
          ? block.text.slice(0, MAX_BLOCK_CHARS)
          : block.text
      const { normalized, indexMap } = normalizeText(text, opts)
      // Fresh regex per block - clone source + flags to reset lastIndex
      // without mutating the caller's compiled regex.
      const r = new RegExp(pattern.regex.source, pattern.regex.flags)
      const blockStart = performance.now()
      let m: RegExpExecArray | null
      while ((m = r.exec(normalized)) !== null) {
        if (performance.now() - blockStart > PER_BLOCK_BUDGET_MS) break
        const normStart = m.index
        const normEnd = m.index + m[0].length
        const startOrig = indexMap[normStart]
        // indexMap has a sentinel at the end; safe for normEnd === normalized.length.
        const endOrig = normEnd < indexMap.length ? indexMap[normEnd] : text.length
        if (endOrig <= startOrig) {
          // Zero-length match (regex like `\b` or `(?=x)`). Advance to
          // avoid infinite loop and skip the empty match.
          if (r.lastIndex === m.index) r.lastIndex++
          continue
        }
        const local = localCounters[block.field] ?? 0
        localCounters[block.field] = local + 1
        matches.push({
          messageId: message.id,
          field: block.field,
          start: startOrig,
          end: endOrig,
          matched: text.slice(startOrig, endOrig),
          sourceText: text,
          globalIndex: globalIndex++,
          localIndex: local,
        })
        if (matches.length >= MAX_MATCHES) {
          return {
            matches,
            status: 'too-many',
            error: null,
            durationMs: performance.now() - t0,
          }
        }
        // Defend against zero-length match advance failure (some Unicode
        // lookaround patterns can match empty at the same position).
        if (m.index === r.lastIndex) r.lastIndex++
      }
    }
  }
  return {
    matches,
    status: 'ok',
    error: null,
    durationMs: performance.now() - t0,
  }
}

// ── Convenience helpers used by the find bar and bubble renderers ────────

// Group matches by messageId for O(1) lookup during render. The rehype
// plugin and plain-text highlighters receive only the matches that touch
// their own message, so they don't re-scan the full list.
export function groupMatchesByMessage(matches: Match[]): Map<string, Match[]> {
  const out = new Map<string, Match[]>()
  for (const m of matches) {
    let arr = out.get(m.messageId)
    if (!arr) {
      arr = []
      out.set(m.messageId, arr)
    }
    arr.push(m)
  }
  return out
}

// Filter matches for a given field (e.g. UserBubble wants only 'user' +
// 'attachment.name' matches for its message).
export function matchesForField(matches: Match[] | undefined, field: SearchField): Match[] {
  if (!matches) return []
  return matches.filter((m) => m.field === field)
}

// Build a snippet around the FIRST match in a block of text - used by the
// peek dropdown to show context. `radius` chars on each side, with `…`
// when truncated. Preserves original casing.
export interface Snippet {
  before: string
  match: string
  after: string
  truncatedStart: boolean
  truncatedEnd: boolean
}

export function buildSnippet(
  sourceText: string,
  start: number,
  end: number,
  radius = 40
): Snippet {
  const s = Math.max(0, start - radius)
  const e = Math.min(sourceText.length, end + radius)
  return {
    before: sourceText.slice(s, start),
    match: sourceText.slice(start, end),
    after: sourceText.slice(end, e),
    truncatedStart: s > 0,
    truncatedEnd: e < sourceText.length,
  }
}
