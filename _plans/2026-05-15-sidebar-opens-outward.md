# Sidebar opens outward (grows the window leftward)

Date: 2026-05-15
Status: shipped

## Goal

When the user opens the file-tree sidebar, the main chat content must keep
its exact pixel width. The sidebar should appear from "outside" the original
window rather than steal space from the chat. Closing the sidebar reverses
the resize.

Driven by the user's pain point: today, opening the sidebar shrinks the chat
by 256px and pushes content rightward, which is jarring while reading or
typing a Hebrew message.

## Constraints

- WebViews cannot paint outside their window — must resize the actual OS
  window, not just the React layout.
- Must work on Windows (primary platform), single and multi-monitor.
- Cannot let the window escape the monitor's left edge.
- Should survive arbitrary window manual-resize between open and close.
- Cannot block the UI on slow IPC — fallback to legacy in-window toggle if
  Tauri calls fail.

## Approach (chosen)

**Option 1 from the conversation: grow the window itself on toggle.**

On open:
1. Read `outerPosition()`, `innerSize()`, `scaleFactor()`, `currentMonitor()`.
2. Compute leftward growth = `min(sidebarPx, outerX - monitor.position.x)`
   so the window can't escape its monitor.
3. Compute rightward growth = the rest. When the window is mid-screen,
   leftward = full sidebar width and rightward = 0. When the window is
   against the monitor's left edge, leftward = 0 and rightward = full
   sidebar width (we grow rightward like a normal in-window sidebar in
   that degenerate case).
4. Store `leftGrowth` in a ref so close knows how much to undo.
5. `Promise.all([setPosition(...), setSize(...)])` to minimize visual gap.
6. Then flip `sidebarOpen` to true so React mounts the Sidebar.

On close: flip state first (sidebar unmounts), then shrink and reposition by
the stored `leftGrowth`. Order matters — if we shrunk first while the sidebar
was still mounted, the chat would briefly render at `(innerW - sidebarPx)`
with the sidebar still claiming 256px out of a smaller window, squashing the
chat to near-zero width.

If any Tauri IPC throws, catch and fall back to plain `setSidebarOpen((o) => !o)` —
the sidebar still works the legacy way (chat shrinks), so we never lose the
feature.

## Alternatives rejected

**Option 2 — second borderless window pinned to the left edge.**
True "external" sidebar, no impact on main content layout. Rejected because:
- Two OS windows means two focus states, two title bars (or one borderless
  with sync hacks), two drop shadows that may overlap weirdly.
- Manual move/resize of the main window has to be tracked and forwarded.
- Z-order glitches on Windows when dragging across monitors.
- ~10x the implementation cost for marginal user benefit; if the user ever
  asks for the sidebar to be detachable, we can revisit.

**Option 3 — keep current behavior (sidebar takes pixels from chat).**
Rejected by the user — the originating complaint. Listed for completeness.

## Files touched

- `src-tauri/capabilities/default.json` — added `core:window:allow-set-size`
  and `core:window:allow-set-position` to the capability list. `core:default`
  covers the read permissions (scaleFactor, outerPosition, innerSize,
  currentMonitor) but not the writes.
- `src/App.tsx`:
  - Imported `currentMonitor`, `PhysicalPosition`, `PhysicalSize` from
    `@tauri-apps/api/window`.
  - Added `SIDEBAR_CSS_WIDTH = 256` module constant near the other
    module-level regex/set constants.
  - Added `leftwardGrowthRef = useRef(0)` next to the `sidebarOpen` state.
  - Added `toggleSidebar` `useCallback` next to `refreshSidebar`.
  - Updated 2 call sites to use `toggleSidebar`:
    - The `/focus` slash-command handler.
    - The edge toggle button in the JSX.

## Observability

Every step logs to the console under `[glyph sidebar]`:
- `toggle start` — entry point, with `opening: bool`.
- `state before` — current position, size, sidebarPx, scale.
- `grow` (open path) — sidebarPx, leftRoom (pixels available on the left),
  leftGrowth (actually applied), rightGrowth, monitorLeft.
- `shrink` (close path) — sidebarPx, leftGrowth being undone.
- `toggle done` — completion, with `opening: bool`.
- `resize failed, falling back to in-window toggle:` (error path) — full
  error, then state-only toggle.

Pasted into the console these are enough to diagnose: which call fired, what
the OS state was before, what we tried to apply, and whether it succeeded.

## Security

- No user input flows into the resize math — all values come from Tauri's
  own window APIs.
- The new permissions (`allow-set-size`, `allow-set-position`) only let the
  app resize/reposition its OWN window via IPC; they don't expose any new
  surface to outside parties.
- Fallback path is unconditional — if a permission is ever revoked, the
  feature gracefully degrades, it doesn't crash.

## QA (mental walkthrough)

Golden path: window mid-screen, open → window grows 256px leftward, chat
holds position. Close → window shrinks 256px from the left, chat holds.

Edge — window flush left at x=0: open → leftRoom=0, leftGrowth=0,
rightGrowth=256. Window grows 256px rightward. Chat shifts left because
sidebar appears at left. Close → grows leftward by 0 (no-op for position),
shrinks 256 from right. Acceptable degenerate behavior; logs clearly show
why.

Edge — partial: window at x=100, sidebar 256. leftRoom=100, leftGrowth=100,
rightGrowth=156. Window now spans x=0..(origW+256). Close → shifts right by
100, shrinks 256 from right. Returns to original bounds. ✓

Edge — user moves window between open and close: open at x=500
(leftGrowth=256). User drags to x=900. Close → shifts right by 256, shrinks
256. Window is at x=1156..1156+origW. Right edge moves right by 256
compared to "expected." Acceptable — user moved the window between toggles;
we preserve their drag intent on the left side, the right side absorbs the
shrink.

Edge — Tauri throws (permission missing, IPC error): catch hits, we fall
back to plain `setSidebarOpen((o) => !o)`. Sidebar still appears; chat
shrinks like before. User can still use the app.

## Open questions

- Should `sidebarOpen` persist across app restarts? Currently no — feature
  doesn't change that. If we add persistence later, we'll also need to
  apply the same outward resize on app launch when restoring `true`,
  otherwise the window won't match the rendered state.
- Should the resize be animated? Tauri's `setSize`/`setPosition` are
  instant. We'd need a rAF loop calling setSize/setPosition repeatedly,
  which is choppy on Windows. Punted — instant feels fine in practice.
