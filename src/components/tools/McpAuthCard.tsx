// MCP authentication card.
//
// _plans/2026-05-22-claude-coverage-full-handling.md §2.1.
//
// Claude's first-party MCP servers (Gmail, Google Calendar, Google
// Drive, and future additions) expose `mcp__<server>__authenticate`
// and `mcp__<server>__complete_authentication` tools. The dispatcher
// surfaces them as tool_use events like any other tool. Before this
// component, Glyph rendered them as generic pills — a 1-liner with
// the tool name and no UI cue that an OAuth handshake was happening.
//
// What this component does instead: pattern-detects the tool name
// (`mcp__<server>__authenticate` or `__complete_authentication`),
// derives a human-readable service name and an icon from the prefix,
// and renders one of three states based on `tool.status`:
//
//   - running → spinner + "Connecting to <Service>…" /
//                "Completing <Service> sign-in…"
//   - done    → green check + "Connected to <Service>"
//   - error   → amber warning + "Couldn't connect to <Service>"
//
// Pattern detection is forward-compatible. When claude adds Notion,
// Linear, Slack, or anything else under the same `mcp__<server>__`
// convention, this card handles them automatically with the fallback
// icon. The known-icon list is small — Gmail, Calendar, Drive — to
// avoid maintaining a bespoke catalogue.

import type { ReactNode } from 'react'

// Inline icons. Glyph has no icon-library dependency on purpose —
// every SVG used in the chat surface lives in JSX so bundle size
// stays bounded and theming uses `currentColor`. The five icons below
// cover the MCP-auth states; the catalogue stays small intentionally.

const ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
}

const MailIcon = () => (
  <svg {...ICON_PROPS}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3 7 9 6 9-6" />
  </svg>
)
const CalendarIcon = () => (
  <svg {...ICON_PROPS}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 9h18M8 3v4M16 3v4" />
  </svg>
)
const DriveIcon = () => (
  <svg {...ICON_PROPS}>
    <path d="M3 17h18M5 17l4-12h6l4 12" />
    <path d="m9 5-6 12M15 5l6 12" />
  </svg>
)
const PlugIcon = () => (
  <svg {...ICON_PROPS}>
    <path d="M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0V8zM12 17v5" />
  </svg>
)
const CheckIcon = () => (
  <svg {...ICON_PROPS} width={14} height={14}>
    <path d="m5 13 4 4L19 7" />
  </svg>
)
const AlertIcon = () => (
  <svg {...ICON_PROPS} width={14} height={14}>
    <path d="M12 9v4M12 17h.01" />
    <circle cx="12" cy="12" r="10" />
  </svg>
)

// Phases of the auth flow. claude calls `authenticate` first, then
// (after the user pastes back an OAuth code) `complete_authentication`.
// Both can independently succeed or fail.
export type McpAuthVerb = 'authenticate' | 'complete_authentication'

export interface McpAuthMatch {
  /** Raw server prefix from the tool name (e.g. "claude_ai_Gmail"). */
  server: string
  verb: McpAuthVerb
}

/**
 * Parse a tool name. Returns null when the name doesn't match either
 * MCP-auth verb. Caller uses null to fall back to the generic pill.
 */
// eslint-disable-next-line react-refresh/only-export-components -- coverage helper colocated with the component that consumes it; cross-file extraction queued as follow-up to _plans/2026-05-22-claude-coverage-full-handling.md.
export function parseMcpAuthTool(name: string): McpAuthMatch | null {
  if (!name.startsWith('mcp__')) return null
  const rest = name.slice('mcp__'.length)
  if (rest.endsWith('__complete_authentication')) {
    return {
      server: rest.slice(0, -'__complete_authentication'.length),
      verb: 'complete_authentication',
    }
  }
  if (rest.endsWith('__authenticate')) {
    return {
      server: rest.slice(0, -'__authenticate'.length),
      verb: 'authenticate',
    }
  }
  return null
}

/**
 * Convert a raw MCP server prefix into a display label. The prefix
 * follows claude's convention: lowercase + underscores. We strip the
 * leading `claude_ai_` namespace when present (every first-party
 * server uses it), then replace remaining underscores with spaces.
 *
 *   claude_ai_Gmail            → "Gmail"
 *   claude_ai_Google_Calendar  → "Google Calendar"
 *   custom_server              → "custom server"
 */
// eslint-disable-next-line react-refresh/only-export-components -- same colocation justification as parseMcpAuthTool above.
export function humanizeMcpServer(server: string): string {
  const stripped = server.startsWith('claude_ai_')
    ? server.slice('claude_ai_'.length)
    : server
  return stripped.replace(/_/g, ' ').trim() || server
}

/**
 * Pick a Lucide icon for a known server. Returns `null` so the
 * caller can use a default fallback if the prefix doesn't match.
 * The check is case-insensitive against the humanized name — the
 * raw server prefix sometimes camel-cases (`Gmail` vs `gmail`).
 */
function iconForServer(server: string): ReactNode {
  const norm = humanizeMcpServer(server).toLowerCase()
  if (norm.includes('gmail') || norm === 'mail') return <MailIcon />
  if (norm.includes('calendar')) return <CalendarIcon />
  if (norm.includes('drive')) return <DriveIcon />
  return <PlugIcon />
}

interface Props {
  match: McpAuthMatch
  status: 'running' | 'done' | 'error'
  /** Same i18next-shape translator the rest of App.tsx uses. Typed
   * loosely so both the bare `(key, opts) => string` shape and the
   * narrower TFunction<"chat"> returned by useTranslation(['chat'])
   * are accepted — only this component decides which keys to look
   * up, and the keys it uses are not in any namespace catalog yet. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: (key: any, opts?: any) => string
  /**
   * _plans/2026-05-26-bubble-timestamps.md. Pre-formatted bubble time
   * + tooltip. Computed by the ToolBubble call site so the pill stays
   * inline-flex and doesn't depend on App.tsx's BubbleTimestamp
   * (which would be a reverse import). Pass `null` to suppress the
   * trailing stamp (legacy data, or stamps disabled in settings).
   */
  timeLabel?: string | null
  timeTooltip?: string | null
}

export function McpAuthCard({
  match,
  status,
  t,
  timeLabel,
  timeTooltip,
}: Props) {
  const service = humanizeMcpServer(match.server)

  let statusIcon: ReactNode
  let statusText: string
  let tintBg: string
  let tintFg: string

  if (status === 'error') {
    statusIcon = <AlertIcon />
    statusText = t('mcpAuthCard.error', {
      defaultValue: "Couldn't connect to {{service}}",
      service,
    })
    tintBg = 'rgba(220, 38, 38, 0.08)'
    tintFg = '#b91c1c'
  } else if (status === 'done') {
    statusIcon = <CheckIcon />
    statusText = t('mcpAuthCard.connected', {
      defaultValue: 'Connected to {{service}}',
      service,
    })
    tintBg = 'rgba(22, 163, 74, 0.08)'
    tintFg = '#15803d'
  } else {
    // running
    statusIcon = <Spinner />
    statusText =
      match.verb === 'complete_authentication'
        ? t('mcpAuthCard.completing', {
            defaultValue: 'Completing {{service}} sign-in…',
            service,
          })
        : t('mcpAuthCard.connecting', {
            defaultValue: 'Connecting to {{service}}…',
            service,
          })
    tintBg = 'rgba(59, 130, 246, 0.08)'
    tintFg = '#1d4ed8'
  }

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 12px',
        background: tintBg,
        color: tintFg,
        borderRadius: 8,
        border: `1px solid ${tintFg}33`,
        fontSize: 13,
        lineHeight: 1.4,
        maxWidth: '100%',
      }}
    >
      <span style={{ opacity: 0.85 }}>{iconForServer(match.server)}</span>
      <span style={{ fontWeight: 500 }}>{service}</span>
      <span style={{ opacity: 0.65 }}>·</span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {statusIcon}
        <span dir="auto">{statusText}</span>
      </span>
      {timeLabel && (
        // Trailing HH:MM stamp. Inline so the pill stays a single-row
        // affordance; same visual weight as the leading "·" separator.
        <>
          <span style={{ opacity: 0.4 }}>·</span>
          <span
            dir="ltr"
            title={timeTooltip ?? timeLabel}
            aria-label={timeTooltip ?? timeLabel}
            style={{
              opacity: 0.6,
              fontVariantNumeric: 'tabular-nums',
              fontFamily:
                'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 11,
            }}
          >
            {timeLabel}
          </span>
        </>
      )}
    </div>
  )
}

// Inline spinner — avoids pulling a CSS animation across files for
// one component. Uses an SVG arc so it renders consistently across
// dark/light themes via `currentColor`.
function Spinner() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={{
        animation: 'mcp-auth-spin 0.9s linear infinite',
      }}
    >
      <style>{`@keyframes mcp-auth-spin { to { transform: rotate(360deg); } }`}</style>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path
        d="M21 12a9 9 0 0 1-9 9"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}
