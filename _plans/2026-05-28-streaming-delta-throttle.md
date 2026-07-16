---
name: Streaming delta throttle to fix WebView2 OOM
description: rAF-based per-session buffer for sdk:assistant_delta to stop the O(N²) setSessions spike that blows the renderer on long Claude replies
status: approved
created: 2026-05-28
---

# Streaming delta throttle (WebView2 OOM fix)

## Problem

Glyph's UI process (WebView2 / Chromium) crashes with `Out of Memory` "every once in a while." The crash correlates with long Claude replies in long-running sessions.

Root cause is the `sdk:assistant_delta` handler at [src/App.tsx:20923-20945](../src/App.tsx#L20923-L20945). For every per-token delta event (50+/sec during a stream), it runs:

```ts
setSessions((prev) => prev.map((s) => ({
  ...s,
  streamingAssistantText: (s.streamingAssistantText ?? '') + payload.text,
})))
```

Per delta this allocates:
1. A new `sessions` array (shallow copy of every session).
2. A new session object.
3. A new string `old + new` — the old string becomes garbage (so a 50 KB streamed reply allocates ~50 KB × N_deltas of total string memory before GC reclaims).
4. A full React re-render of the streaming pane, which re-parses the growing markdown blob ([src/App.tsx:16203](../src/App.tsx#L16203)).

With multiple tabs and a long reply, allocation can outrun GC inside the WebView2 renderer's memory ceiling. Renderer dies. User sees the Hebrew crash screen in the screenshot.

## Goal

Cut state-update churn on streaming deltas by ~90%+ without changing observed UX (text still appears live, no flicker, no lost tokens), so renderer OOMs stop.

Success criteria:
- Long Claude replies (10+ KB of streamed text) no longer trigger WebView2 OOM under normal use (3–8 open tabs).
- Streaming text still renders within one frame of arrival (~16ms), so user perception is unchanged.
- No regression in the existing terminal-event behavior: `sdk:assistant` overwrite, `sdk:assistant_stream_done` promote-to-message, `sdk:result` / `sdk:error` / `sdk:cancelled` clear paths all still work identically.
- Ghost-bubble still disappears cleanly when the canonical message lands.

## Constraints

- One-file change to `src/App.tsx`, additive only; no shape changes to `Session`, no new tracked state, no new types exposed.
- Must match the file's existing style: lives inside the same `useEffect` as the `register()` calls, uses the same logging namespace (`[stream partial]`).
- Must respect the existing `!s.isStreaming` guard — stray deltas after the turn ended are still dropped.
- Cleanup on unmount (cancel pending rAF, clear buffer) — mirror the existing `unlistenFns` lifecycle.
- No library additions. Pure React + rAF.

## Approach (recommended)

Buffer deltas per-session in a `Map<sessionUid, string>` local to the effect. Coalesce flushes via a single `requestAnimationFrame`. One `setSessions` per animation frame instead of one per token.

Pseudocode:

```ts
const pendingDeltas = new Map<string, string>()
let flushScheduled = false

const flushPendingDeltas = () => {
  flushScheduled = false
  if (pendingDeltas.size === 0) return
  const snapshot = new Map(pendingDeltas)
  pendingDeltas.clear()
  setSessions((prev) =>
    prev.map((s) => {
      const buffered = snapshot.get(s.uid)
      if (!buffered) return s
      if (!s.isStreaming) {
        console.warn('[stream partial] dropping flushed delta on idle session', {
          sessionUid: s.uid, bytes: buffered.length,
        })
        return s
      }
      return {
        ...s,
        streamingAssistantText: (s.streamingAssistantText ?? '') + buffered,
      }
    })
  )
}

const scheduleFlush = () => {
  if (flushScheduled) return
  flushScheduled = true
  requestAnimationFrame(flushPendingDeltas)
}
```

The `sdk:assistant_delta` handler shrinks to:

```ts
register<{ session_uid: string; text: string }>('sdk:assistant_delta', (payload) => {
  pendingDeltas.set(
    payload.session_uid,
    (pendingDeltas.get(payload.session_uid) ?? '') + payload.text,
  )
  scheduleFlush()
})
```

Terminal-event handling:
- `sdk:assistant_stream_done`: call `flushPendingDeltas()` synchronously **before** the existing setSessions, so the promote-to-message path sees the full streamed text. React 18 batches the two setSessions into one render and the second sees post-flush state via `prev`.
- `sdk:assistant`, `sdk:result`, `sdk:error`, `sdk:cancelled`: `pendingDeltas.delete(payload.session_uid)` — the buffer is stale because state is being reset.

Cleanup: in the existing effect-return, add a cancel for any scheduled rAF and clear the map.

Why this works:
- Per-token churn collapses to per-frame churn: ~60 setSessions/sec ceiling instead of unbounded.
- The buffer holds only the un-flushed delta tail, not the full text — at most one frame's worth of tokens. Memory cost is negligible.
- Snapshot-then-clear inside `flushPendingDeltas` guarantees no delta is lost if one arrives mid-flush.
- Existing `!isStreaming` guard still applies, just after the buffer drain instead of inline.

## Alternatives considered and rejected

**Render plain text during stream, parse markdown only on done.** Helps render cost but doesn't reduce setSessions calls or string-concat churn — the root cause is the state-update rate, not markdown parsing alone. Also a UX regression (no syntax highlighting / formatting during the stream).

**Rolling cap on `messages` per session.** Real long-term win for multi-hour sessions, but doesn't help a single long reply blow the renderer in one shot — which is the observed failure mode. Bigger change (archive logic, restore-from-disk). Defer to a separate plan.

**Idle-tab transcript eviction.** Bigger architectural change (lifecycle, race conditions on tab re-activation). Defer.

**`setTimeout(flush, 50)` instead of rAF.** Equivalent in cost, but rAF is the natural cadence for UI updates and matches the existing scroll-tick pattern in this file ([src/App.tsx:21443-21474](../src/App.tsx#L21443-L21474)).

## Observability (rule 14)

Existing logs preserved:
- `[stream partial] dropping delta on idle session` (now `[stream partial] dropping flushed delta on idle session` since the drop happens at flush time, not delta time).
- `[stream partial] stream_done`.
- `[stream partial] promoting streamed text to message ...`.

New log (debug-only, gated to not be noisy):
- One-time per stream start: `[stream partial] flush throttle armed` with `{ sessionUid }` — helps confirm the throttle is engaged.

Decision: skip per-flush logging. Would be 60 lines/sec of noise. The user can verify the throttle is working by watching `msedgewebview2.exe` memory in Task Manager and by seeing the existing `stream_done` log fire at end-of-turn with reasonable byte counts.

## Settings audit (rule 15)

Does the user want to control this? **No.** The flush interval is `requestAnimationFrame` (one frame, ~16ms). Faster makes no perceptual difference and reintroduces the OOM risk. Slower is perceptible as choppy text. There's no useful knob to expose. If a power user ever wants to disable the throttle for debugging, they can comment out the `scheduleFlush` line — but we don't need a Settings entry for that.

## Security (rule 13)

No new attack surface. Buffer holds the same text payloads that already flow through `sdk:assistant_delta` (Tauri-emitted, originating from the backend's parse of Claude's stdout). No new IPC, no new persistence, no user-input parsing. Same trust boundary as today.

## QA plan (rule 6)

Golden path:
- [ ] Short reply (under 1KB): renders correctly, no ghost bubble lingering, canonical message lands.
- [ ] Long reply (10+ KB streamed): no OOM, text appears live (subjectively smooth), canonical message replaces ghost cleanly.
- [ ] Tool-heavy turn (thinking + tool calls + final text): ghost bubble only for the final-text portion, no orphan ghost after `sdk:result`.

Edge cases:
- [ ] Delta arriving after `sdk:result`: existing `!isStreaming` guard fires at flush time, dropped with the warn log.
- [ ] User cancels mid-stream (Esc / cancel button): `sdk:cancelled` fires, buffer is cleared, no ghost bubble persists.
- [ ] Backend errors mid-stream: `sdk:error` fires, buffer cleared, ghost gone.
- [ ] Multi-tab streaming: each tab buffers independently, no cross-tab leakage. Switch tabs mid-stream, switch back — streamed text intact.
- [ ] Stream ends with `sdk:assistant_stream_done` but no `sdk:assistant`: promote-to-message path includes the final flushed tokens.
- [ ] Effect re-mount (e.g. hot reload): cleanup drops pending rAF and buffer, no orphaned timers.

Regression check:
- [ ] No change in scroll behavior, tab-dot, composer pill, or any UI element tied to `isStreaming`.
- [ ] AskUserQuestion watchdog still fires when applicable (its detection runs in `sdk:result`, which still sees the same final state).
- [ ] Todo-MCP missed-usage check unchanged.

## Open questions

None blocking. The fix is surgical and reversible.

## Files touched

- `src/App.tsx` — additive: ~30 lines inside the existing event-registration `useEffect` (declarations + delete calls in terminal handlers + cleanup line).

## Future work (out of scope for this plan)

- Rolling cap on `messages` array (separate plan if OOMs persist).
- Idle-tab transcript eviction (separate plan).
- Profile-driven heap audit if either of the above is needed.
