// Connected MCP servers chip row.
//
// _plans/2026-05-22-claude-coverage-full-handling.md §2.2.
//
// Glyph parses `mcp_servers` out of the `system/init` payload and
// stores the list on the Session, but before this component there
// was no place in the UI that surfaced it — the user could see "I'm
// connected to Gmail" only by reading the raw init payload in the
// dev console. This row sits above the composer and shows one chip
// per connected server, with the same humanized labels + inline
// icons used by McpAuthCard.
//
// Hides itself when there are no servers connected (the default
// claude session has none, and a blank strip would just waste
// vertical real-estate). Pure display — no clicks, no hover state.
// A future iteration may open a per-server detail drawer; for v1
// the chips are passive surface area.

import type { ReactNode } from 'react'

import { humanizeMcpServer } from './tools/McpAuthCard'

// Mirror the icon picker from McpAuthCard so a chip and its
// corresponding auth card show the same glyph. We re-export inline
// instead of pulling from McpAuthCard to keep the two files
// independent — McpAuthCard is per-tool-use, this is per-session.

const ICON_PROPS = {
  width: 14,
  height: 14,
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

function iconFor(server: string): ReactNode {
  const norm = humanizeMcpServer(server).toLowerCase()
  if (norm.includes('gmail') || norm === 'mail') return <MailIcon />
  if (norm.includes('calendar')) return <CalendarIcon />
  if (norm.includes('drive')) return <DriveIcon />
  return <PlugIcon />
}

interface Props {
  servers: string[]
  /** Same i18next-shape translator the rest of App.tsx uses. */
  t: (key: string, opts?: Record<string, unknown>) => string
}

export function McpServerChips({ servers, t }: Props) {
  if (!servers || servers.length === 0) return null

  const tooltipLabel = t('mcpServerChips.connected', {
    defaultValue: 'Connected',
  })

  return (
    <div
      role="status"
      aria-label={tooltipLabel}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
        padding: '4px 14px',
        fontSize: 12,
        color: 'var(--glyph-mcp-chip-fg, var(--glyph-fg-2, #6b7280))',
        borderTop: '1px solid var(--glyph-mcp-chip-divider, rgba(0,0,0,0.06))',
      }}
    >
      {servers.map((server) => {
        const label = humanizeMcpServer(server)
        return (
          <span
            key={server}
            title={`${tooltipLabel}: ${label}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '2px 8px',
              borderRadius: 999,
              background: 'var(--glyph-mcp-chip-bg, rgba(34, 197, 94, 0.10))',
              color: 'var(--glyph-mcp-chip-pill-fg, #15803d)',
              border: '1px solid var(--glyph-mcp-chip-border, rgba(34, 197, 94, 0.22))',
              lineHeight: 1.2,
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'inline-block',
                width: 6,
                height: 6,
                borderRadius: 999,
                background: 'currentColor',
              }}
            />
            {iconFor(server)}
            <span dir="auto">{label}</span>
          </span>
        )
      })}
    </div>
  )
}
