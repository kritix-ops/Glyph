// Rate-limit banner.
//
// _plans/2026-05-22-claude-coverage-full-handling.md §2.3.
//
// Claude's `rate_limit_event` was a confirmed silent fall-through
// before Phase 3 of the harness coverage work. The dispatcher in
// src-tauri/src/dispatch.rs now emits `sdk:rate_limit_event` with the
// raw JSON, but no frontend listener has consumed it until now —
// users hitting a rate limit just see "nothing happens" with no
// indication why.
//
// This component renders a persistent amber band immediately above
// the composer when a rate limit is active. It auto-unmounts when
// the reset time passes (the parent unsets the state). No dismiss
// affordance — the limit is real, suppressing the indicator while
// it's in force would defeat the purpose.
//
// Wire shape (defensive — claude has shipped two slightly different
// payloads historically):
//   - `rate_limits.five_hour.resets_at` / `seven_day.resets_at`
//     (epoch seconds OR ms — see normalizeEpoch). This is the shape
//     mirrored in the `result` event handler at dispatch.rs:560.
//   - flat `resets_at` or `retry_after_seconds` as a fallback.
//
// Settings: `harness.rateLimit.banner` toggle in Claude Coverage.
// Default ON. When OFF, the parent passes `enabled={false}` and the
// component renders nothing.

import { useEffect, useMemo, useState } from 'react'

export interface RateLimitState {
  /** epoch ms when the current limit window unlocks */
  resetsAtMs: number
  /** "five_hour" | "seven_day" | "unknown" — drives the headline */
  windowKind: RateLimitWindow
  /** 0..100; absent for retry_after-shaped payloads */
  usedPercentage?: number
}

export type RateLimitWindow = 'five_hour' | 'seven_day' | 'unknown'

interface Props {
  state: RateLimitState | null
  enabled: boolean
  onExpired: () => void
  /**
   * Translator passthrough. Matches Glyph's i18next-style signature:
   * the second arg is an options bag (interpolation values + a
   * `defaultValue` for the English fallback). Used so this component
   * can ship without forcing the parent to know its key namespace.
   */
  t: (key: string, opts?: Record<string, unknown>) => string
}

// Convert an epoch field from claude's payload to milliseconds. Values
// below 1e12 are heuristically seconds (10-digit epoch); everything
// else is treated as milliseconds. This matches the convention used
// by the result-payload handler — see [dispatch.rs:566] note.
// eslint-disable-next-line react-refresh/only-export-components -- coverage helper colocated with the component that consumes it; cross-file extraction queued as follow-up to _plans/2026-05-22-claude-coverage-full-handling.md.
export function normalizeEpoch(raw: number): number {
  return raw < 1e12 ? raw * 1000 : raw
}

// Pull a usable RateLimitState out of the raw JSON the Rust handler
// emitted. Returns null when no resets_at is decodable — the banner
// hides rather than showing a permanently-stuck UI with no countdown.
//
// Order of preference (most specific → least):
//   1. five_hour window (shorter, more urgent)
//   2. seven_day window
//   3. flat resets_at
//   4. flat retry_after_seconds (computed from `Date.now()`)
// eslint-disable-next-line react-refresh/only-export-components -- same colocation justification as normalizeEpoch above.
export function parseRateLimitPayload(raw: unknown): RateLimitState | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>

  const rateLimits =
    (obj.rate_limits as Record<string, unknown> | undefined) ?? obj

  const fiveHour = rateLimits?.five_hour as Record<string, unknown> | undefined
  const sevenDay = rateLimits?.seven_day as Record<string, unknown> | undefined

  const fiveHourEpoch = numberOrNull(fiveHour?.resets_at)
  const sevenDayEpoch = numberOrNull(sevenDay?.resets_at)
  const flatEpoch = numberOrNull(obj.resets_at)
  const retryAfter = numberOrNull(obj.retry_after_seconds)

  if (fiveHourEpoch != null) {
    return {
      resetsAtMs: normalizeEpoch(fiveHourEpoch),
      windowKind: 'five_hour',
      usedPercentage: numberOrNull(fiveHour?.used_percentage) ?? undefined,
    }
  }
  if (sevenDayEpoch != null) {
    return {
      resetsAtMs: normalizeEpoch(sevenDayEpoch),
      windowKind: 'seven_day',
      usedPercentage: numberOrNull(sevenDay?.used_percentage) ?? undefined,
    }
  }
  if (flatEpoch != null) {
    return {
      resetsAtMs: normalizeEpoch(flatEpoch),
      windowKind: 'unknown',
    }
  }
  if (retryAfter != null && retryAfter > 0) {
    return {
      resetsAtMs: Date.now() + retryAfter * 1000,
      windowKind: 'unknown',
    }
  }
  return null
}

function numberOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return null
}

function formatCountdown(msLeft: number): string {
  if (msLeft <= 0) return '0s'
  const total = Math.floor(msLeft / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) {
    return `${hours}h ${minutes.toString().padStart(2, '0')}m`
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds.toString().padStart(2, '0')}s`
  }
  return `${seconds}s`
}

export function RateLimitBanner({ state, enabled, onExpired, t }: Props) {
  const [now, setNow] = useState(() => Date.now())

  // Tick every second while the banner is mounted with a live state.
  // No-op for null state — saves a setInterval when nothing is active.
  useEffect(() => {
    if (!state) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [state])

  const msLeft = useMemo(() => {
    if (!state) return 0
    return state.resetsAtMs - now
  }, [state, now])

  // Parent owns the state — tell it when the window passes so it can
  // clear the slot. Effect rather than render-time so we don't fire
  // setState during render.
  useEffect(() => {
    if (!state) return
    if (msLeft <= 0) {
      console.info('[rate limit banner] expired window', {
        kind: state.windowKind,
      })
      onExpired()
    }
  }, [msLeft, state, onExpired])

  if (!enabled || !state || msLeft <= 0) {
    return null
  }

  const countdown = formatCountdown(msLeft)
  const windowFallback =
    state.windowKind === 'five_hour'
      ? '5-hour window'
      : state.windowKind === 'seven_day'
      ? 'Weekly window'
      : 'Rate limit'
  const windowLabel = t(`rateLimitBanner.window.${state.windowKind}`, {
    defaultValue: windowFallback,
  })
  const usagePart =
    state.usedPercentage != null && Number.isFinite(state.usedPercentage)
      ? ` · ${state.usedPercentage.toFixed(0)}%`
      : ''
  const message = t('rateLimitBanner.message', {
    defaultValue: '{{window}}{{usage}} — resets in {{countdown}}',
    window: windowLabel,
    usage: usagePart,
    countdown,
  })

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 14px',
        background: 'var(--glyph-rate-limit-bg, rgba(245, 158, 11, 0.12))',
        color: 'var(--glyph-rate-limit-fg, #b45309)',
        borderTop: '1px solid var(--glyph-rate-limit-border, rgba(245, 158, 11, 0.28))',
        borderBottom: '1px solid var(--glyph-rate-limit-border, rgba(245, 158, 11, 0.28))',
        fontSize: 13,
        lineHeight: 1.4,
      }}
    >
      <span aria-hidden="true">⚠</span>
      <span>{message}</span>
    </div>
  )
}
