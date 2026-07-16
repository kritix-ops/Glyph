// Remark plugin: walks the mdast tree of a chat bubble and replaces
// plain-text file-path mentions (`_plans/foo.md`, `./notes.txt`, etc.)
// with `link` nodes whose URLs use the internal `glyph://file/...`
// scheme. The `a` component override in App.tsx intercepts that scheme
// and routes to the in-app markdown reader instead of `openExternal`.
//
// Why a remark plugin instead of a regex pass on the markdown source:
//   - Source-level replace would corrupt content inside fenced code
//     blocks (```...```) and inline code spans (`code`), where Claude
//     deliberately quotes a path verbatim.
//   - Remark visits `text` mdast nodes only. Fenced code becomes a
//     `code` node, inline code becomes an `inlineCode` node, URL
//     autolinks (from remark-gfm) become `link` nodes. None of those
//     are `text`, so they are naturally skipped.
//   - This mirrors the style of `highlightRehype.ts`, which does the
//     same trick one stage later (on hast).
//
// Inline code spans like `` `path/to/foo.md` `` are NOT handled here —
// the `code` component override in App.tsx detects path-shaped inline
// code via `looksLikeFilePath()` (exported below) and renders it as a
// clickable element with the same opener handler.
//
// Plan: _plans/2026-05-27-md-reader-overlay.md.

import type { Plugin } from 'unified'
import type { Root, Text, Link, PhrasingContent, Parent } from 'mdast'

export interface LinkifyOptions {
  // Lowercase extensions WITHOUT the leading dot. Defaults to the
  // three reader-friendly formats from the plan.
  extensions: readonly string[]
  // Master toggle. When false, the plugin returns an identity transform
  // (no walk, no allocations). Lets the user disable autolinking from
  // Settings without removing the plugin from the chain.
  enabled: boolean
  // When false, only inline code spans get the path treatment (handled
  // by the `code` component override, not here). The plain-text walker
  // returns an identity transform. Lets the user opt into the safer
  // backtick-only mode from Settings.
  plainText: boolean
}

export const DEFAULT_LINKIFY_OPTIONS: LinkifyOptions = {
  extensions: ['md', 'txt', 'log'],
  enabled: true,
  plainText: true,
}

// URL scheme owned by the in-app reader. Encoded path is the trailing
// segment so the existing `a` override receives a normal-looking href.
// Decoder lives at the click site (App.tsx) — keep this constant in one
// place so we can grep for both producer and consumer.
export const GLYPH_FILE_SCHEME = 'glyph://file/'

// Build a per-call regex with the user's extension list baked in. We
// don't cache module-level because the user can change `extensions`
// from Settings; rebuilding on each transform is cheap (regex compile
// is microseconds; we already iterate every text node of every render).
//
// Pattern parts:
//   (?<![A-Za-z0-9_])     — left boundary: no word char immediately before
//   [A-Za-z0-9_./\\\-~:]+ — path body: letters, digits, _, ., /, \, -, ~, :
//                           (`:` covers Windows drive letters; `\` is one
//                           backslash since the regex source is a JS
//                           string literal that escapes it once)
//   \.(ext|ext|ext)       — required dotted extension from the list
//   (?![A-Za-z0-9])       — right boundary: no word char immediately after
//
// We do NOT include whitespace in the path body because a path with a
// space in it ("Video Project.md") would be ambiguous against ordinary
// prose ("the file Video Project.md is here"). Users who need spaces
// can wrap the path in backticks; the inline-code path handles those.
function buildPathRegex(extensions: readonly string[]): RegExp {
  const escaped = extensions
    .map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  return new RegExp(
    String.raw`(?<![A-Za-z0-9_])[A-Za-z0-9_./\\\-~:]+\.(?:` +
      escaped +
      String.raw`)(?![A-Za-z0-9])`,
    'gi',
  )
}

// Filter out matches that look like URLs rather than filesystem paths.
// remark-gfm's autolinker usually catches `https://...` before us (the
// URL becomes a `link` node and we never visit its text), but a user
// can defeat the autolinker by writing the URL inside emphasis or
// other constructs. Belt-and-suspenders: skip anything starting with
// a scheme we don't want to claim.
const URL_SCHEME_PREFIXES = ['http://', 'https://', 'ftp://', 'file://']
function looksLikeUrl(s: string): boolean {
  const lower = s.toLowerCase()
  return URL_SCHEME_PREFIXES.some((p) => lower.startsWith(p))
}

// Exported sibling of `buildPathRegex` for callers that just want a
// yes/no answer about a string (the `code` component override uses
// this to decide whether to render an inline code span as a link).
// Anchored: the entire string must be a path-shaped token.
export function looksLikeFilePath(
  text: string,
  extensions: readonly string[] = DEFAULT_LINKIFY_OPTIONS.extensions,
): boolean {
  const t = text.trim()
  if (!t || looksLikeUrl(t)) return false
  // Reuse buildPathRegex but anchor it to the whole string. Easier
  // than maintaining a separate pattern — the cost is one extra
  // RegExp compile per check, still microseconds.
  const escaped = extensions
    .map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const anchored = new RegExp(
    String.raw`^[A-Za-z0-9_./\\\-~:]+\.(?:` + escaped + String.raw`)$`,
    'i',
  )
  return anchored.test(t)
}

// Build the link node for one matched path. Title left null — the
// reader's modal header already shows the resolved path, and we don't
// want a hover tooltip cluttering the chat surface.
function buildLinkNode(path: string): Link {
  return {
    type: 'link',
    url: GLYPH_FILE_SCHEME + encodeURIComponent(path),
    title: null,
    children: [{ type: 'text', value: path }],
  }
}

// Split one text node into (text | link | text | link | ...) siblings.
// Returns the replacement list, or null if no matches were found (in
// which case the caller leaves the node untouched).
function splitTextNode(
  node: Text,
  regex: RegExp,
): PhrasingContent[] | null {
  const value = node.value
  if (!value) return null
  // Clone the regex so /g state doesn't leak across calls.
  const r = new RegExp(regex.source, regex.flags)
  const out: PhrasingContent[] = []
  let cursor = 0
  let m: RegExpExecArray | null
  while ((m = r.exec(value)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (end <= start) {
      // Zero-length match — defend against infinite loop.
      if (r.lastIndex === m.index) r.lastIndex++
      continue
    }
    const matchText = value.slice(start, end)
    if (looksLikeUrl(matchText)) {
      // Treat as plain text — don't claim URLs as filesystem paths.
      continue
    }
    if (start > cursor) {
      out.push({ type: 'text', value: value.slice(cursor, start) })
    }
    out.push(buildLinkNode(matchText))
    cursor = end
  }
  if (out.length === 0) return null
  if (cursor < value.length) {
    out.push({ type: 'text', value: value.slice(cursor) })
  }
  return out
}

// Recursively walk the mdast tree. We operate on PARENT.children so a
// single text node can become 3+ siblings. We never recurse into
// `link` or `linkReference` parents — paths inside an existing link
// stay as the link's label text.
function walk(node: Parent, regex: RegExp): void {
  if (!node.children) return
  const next: PhrasingContent[] = []
  for (const child of node.children) {
    if (child.type === 'text') {
      const split = splitTextNode(child, regex)
      if (split) {
        for (const part of split) next.push(part)
      } else {
        next.push(child)
      }
    } else if (
      child.type === 'link' ||
      child.type === 'linkReference' ||
      child.type === 'inlineCode' ||
      child.type === 'code'
    ) {
      // Don't descend. Link children stay as-is (we don't claim a
      // mention inside an existing link). Code nodes have no text
      // children — they expose a `value` directly — so there's
      // nothing to walk anyway, but the explicit check keeps intent
      // legible.
      next.push(child as PhrasingContent)
    } else if ('children' in child && Array.isArray((child as Parent).children)) {
      walk(child as Parent, regex)
      next.push(child as PhrasingContent)
    } else {
      next.push(child as PhrasingContent)
    }
  }
  node.children = next as typeof node.children
}

// The factory. Mirrors `rehypeHighlightMatches` in highlightRehype.ts:
// returns a Plugin<[], Root> closure that closes over the options.
//
// Usage from App.tsx:
//   <ReactMarkdown
//     remarkPlugins={[remarkGfm, remarkLinkifyFilePaths(options)]}
//   />
export function remarkLinkifyFilePaths(
  options?: Partial<LinkifyOptions>,
): Plugin<[], Root> {
  const cfg: LinkifyOptions = { ...DEFAULT_LINKIFY_OPTIONS, ...options }
  return function () {
    return function transformer(tree: Root) {
      if (!cfg.enabled || !cfg.plainText) return
      const regex = buildPathRegex(cfg.extensions)
      walk(tree as unknown as Parent, regex)
    }
  }
}
