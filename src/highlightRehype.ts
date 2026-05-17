// Rehype plugin: walks the hast tree of a rendered markdown bubble and
// splits text nodes at search-match boundaries, wrapping matches in
// <mark> elements with data attributes so the find bar can scroll to a
// specific match by index.
//
// Why a custom plugin instead of a pre-/post-process step:
//   - Pre-processing markdown source with marker characters breaks
//     markdown parsing (the markers can land inside code fences, inside
//     URLs, anywhere).
//   - Post-processing rendered React nodes loses the original positions.
//   - A rehype plugin operates on the parsed hast tree right before
//     react-markdown converts it to React - exactly where we want to be.
//
// The plugin scans each text node INDEPENDENTLY (not across nodes). This
// means a query like "hello world" won't match if "hello" is bold and
// "world" follows in plain text (they live in different text nodes).
// This is acceptable: the common case is finding plain text within a
// single rendered span, and a cross-element match would visually span
// two styles anyway - questionable to highlight.
//
// Plan: _plans/2026-05-16-in-session-search.md.

import type { Plugin } from 'unified'
import type { Root, Element, Text, ElementContent, Properties } from 'hast'
import type { SearchOpts, SearchField } from './searchEngine'
import { normalizeText } from './searchEngine'

export interface HighlightPluginOpts {
  // Compiled search pattern. Plugin clones it per text node so each scan
  // starts at lastIndex=0 without mutating the caller's regex.
  regex: RegExp | null
  // Normalization settings - must match what the engine used. The
  // plugin re-normalizes each text node so a search for "shalom" still
  // finds "שָׁלוֹם" inside a paragraph.
  opts: SearchOpts
  // The bubble's message id. Stamped on every <mark> as data-message-id
  // so the find bar's scroll-into-view can target a specific bubble.
  messageId: string
  // The field this bubble represents (e.g. 'assistant' for AssistantBubble).
  // Stamped on each <mark> as data-field. Lets the active-match selector
  // distinguish a match in tool.input from a match in tool.output when
  // both live in the same logical bubble.
  field: SearchField
  // The localIndex of the currently-active match within this (messageId,
  // field), if any. The matching <mark> gets the active class.
  activeLocalIndex: number | null
}

// Tailwind classes for the two highlight styles. Inline so the plugin
// has no project-CSS dependency.
const OTHER_MARK_CLASS = 'glyph-find-mark bg-yellow-200 text-inherit rounded-sm px-0.5'
const ACTIVE_MARK_CLASS =
  'glyph-find-mark glyph-find-mark-active bg-sky-400 text-white ring-2 ring-sky-300 rounded-sm px-0.5'

// Build a <mark> hast Element wrapping a single matched substring.
function buildMarkNode(
  text: string,
  isActive: boolean,
  messageId: string,
  field: SearchField,
  localIndex: number
): Element {
  return {
    type: 'element',
    tagName: 'mark',
    // react-markdown converts properties keys to React props. Use
    // hyphenated lowercase for data-* attrs so they survive verbatim
    // through hast-util-to-jsx without being mangled.
    properties: {
      className: isActive ? ACTIVE_MARK_CLASS : OTHER_MARK_CLASS,
      'data-message-id': messageId,
      'data-field': field,
      'data-local-index': String(localIndex),
      'data-active': isActive ? 'true' : 'false',
    } as Properties,
    children: [{ type: 'text', value: text }],
  }
}

// Recursively walk the hast tree, replacing text-node children of each
// parent with a possibly-split sequence of (text | mark) nodes. We have
// to operate on PARENT.children rather than visiting text nodes in place
// because a single text node may need to become 3+ siblings.
function walk(
  node: Root | Element,
  state: { localIndex: number },
  pluginOpts: HighlightPluginOpts
): void {
  const regex = pluginOpts.regex
  if (!regex) return
  if (!('children' in node) || !node.children) return

  const next: ElementContent[] = []
  for (const child of node.children) {
    // Skip code / pre contents for now? No - users DO want to find code.
    // We include code text nodes. Markdown rendering wraps them in <code>
    // / <pre> but the underlying text node still gets <mark>'d.
    if (child.type === 'text') {
      const split = splitTextNode(child, state, pluginOpts)
      for (const part of split) next.push(part)
    } else if (child.type === 'element') {
      walk(child, state, pluginOpts)
      next.push(child)
    } else {
      // Comments, doctypes, raw - pass through unchanged.
      next.push(child as ElementContent)
    }
  }
  node.children = next
}

// Split one text node into a sequence of (text | mark) nodes based on
// regex matches. Returns the new sibling list (which may be just [text]
// when there are no matches).
function splitTextNode(
  textNode: Text,
  state: { localIndex: number },
  pluginOpts: HighlightPluginOpts
): ElementContent[] {
  const original = textNode.value
  if (!original) return [textNode]
  const { normalized, indexMap } = normalizeText(original, pluginOpts.opts)
  if (!normalized) return [textNode]
  // Clone the compiled regex so lastIndex resets independently.
  const r = new RegExp(pluginOpts.regex!.source, pluginOpts.regex!.flags)
  const out: ElementContent[] = []
  let cursor = 0
  let m: RegExpExecArray | null
  while ((m = r.exec(normalized)) !== null) {
    const normStart = m.index
    const normEnd = m.index + m[0].length
    const origStart = indexMap[normStart]
    const origEnd = normEnd < indexMap.length ? indexMap[normEnd] : original.length
    if (origEnd <= origStart) {
      // Zero-length match - defend against infinite loop and skip.
      if (r.lastIndex === m.index) r.lastIndex++
      continue
    }
    if (origStart > cursor) {
      out.push({ type: 'text', value: original.slice(cursor, origStart) })
    }
    const localIndex = state.localIndex++
    const isActive = pluginOpts.activeLocalIndex === localIndex
    out.push(
      buildMarkNode(
        original.slice(origStart, origEnd),
        isActive,
        pluginOpts.messageId,
        pluginOpts.field,
        localIndex
      )
    )
    cursor = origEnd
    if (m.index === r.lastIndex) r.lastIndex++
  }
  if (out.length === 0) return [textNode]
  if (cursor < original.length) {
    out.push({ type: 'text', value: original.slice(cursor) })
  }
  return out
}

// The factory. Returns a unified Plugin that, when added to
// react-markdown's `rehypePlugins`, walks the tree and injects <mark>s.
//
// Usage from a bubble:
//   <ReactMarkdown
//     rehypePlugins={[rehypeHighlightMatches({ regex, opts, messageId, field, activeLocalIndex })]}
//   />
export function rehypeHighlightMatches(
  pluginOpts: HighlightPluginOpts
): Plugin<[], Root> {
  return function () {
    return function transformer(tree: Root) {
      if (!pluginOpts.regex) return
      const state = { localIndex: 0 }
      walk(tree, state, pluginOpts)
    }
  }
}
