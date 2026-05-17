// Cross-window drag-out detection.
//
// WebView2 stopped firing document-level `dragleave` reliably when the
// cursor crosses the window boundary (verified against a real dragend
// log: dragstart fires, dragend fires with dropEffect "move" and
// negative clientY, but no dragleave between them). So we drive the
// trigger ourselves: while a drag is in flight, poll the OS cursor
// position via Tauri and fire the tear-off the instant the cursor
// goes outside the source window's desktop rect.
//
// `cursorOutsideViewport` is the cheap synchronous backstop used in
// `dragend` — if the poll missed the boundary crossing (cursor moved
// faster than one tick), the dragend handler still catches "released
// outside the window" and fires the pop-out then.
//
// Permissions required on the capabilities side:
//   core:window:allow-cursor-position
//   core:window:allow-outer-position
//   core:window:allow-outer-size

import { cursorPosition } from '@tauri-apps/api/window'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'

// Poll cadence. 16ms (~60Hz) trades a tiny amount of extra Tauri IPC
// traffic for a meaningfully tighter "cursor crossed the boundary"
// detection window — which matters because every ms between the
// crossing and the JS poll firing is a ms where the user can release
// the mouse and lose the smooth follow. 50ms was visibly draggy for
// fast tear-offs (the poll often lost the race to dragend). Each
// tick's actual IPC cost is ~5-10ms, so the effective rate is closer
// to 30Hz, which is what we want anyway.
const DEFAULT_POLL_MS = 16

// Synchronous check against the dragend event's own clientX/clientY.
// `clientX < 0` means the cursor was to the left of the WebView's
// client area; `>= innerWidth` means to the right; `< 0` / `>=
// innerHeight` mirror that vertically. Chromium reports true coords
// (negative allowed) so this is reliable - verified against a real
// dragend log showing clientY: -36 when the cursor was 36px above
// the window top.
export function cursorOutsideViewport(e: {
  clientX: number
  clientY: number
}): boolean {
  return (
    e.clientX < 0 ||
    e.clientY < 0 ||
    e.clientX >= window.innerWidth ||
    e.clientY >= window.innerHeight
  )
}

// One-shot async check: query OS cursor position + this window's
// desktop rect, return whether the cursor is outside that rect AND
// the cursor's desktop coords (so the caller can pass them straight
// to the spawner). Returns outside:false / cursor:null on any failure
// - drag-out detection is best-effort and a failed read must never
// block a drag from completing.
export async function isCursorOutsideMainWindow(): Promise<{
  outside: boolean
  cursor: { x: number; y: number } | null
}> {
  try {
    const win = getCurrentWebviewWindow()
    const [cursor, pos, size] = await Promise.all([
      cursorPosition(),
      win.outerPosition(),
      win.outerSize(),
    ])
    const outside =
      cursor.x < pos.x ||
      cursor.x > pos.x + size.width ||
      cursor.y < pos.y ||
      cursor.y > pos.y + size.height
    return { outside, cursor: { x: cursor.x, y: cursor.y } }
  } catch (err) {
    console.warn('[glyph drag-out] cursor/window read failed', err)
    return { outside: false, cursor: null }
  }
}

export interface DragOutPollOptions {
  // Called every tick to decide whether to keep polling. Returns true
  // while the drag this poll was started for is still in flight.
  // Returning false stops the poll quietly - dragend that clears the
  // ref kills any scheduled tick this way.
  isDragging: () => boolean
  // Fired exactly once, when the cursor is first detected outside the
  // window's desktop rect. Receives the cursor's desktop-relative
  // physical coords so the caller can pass them straight to the
  // window spawner. Poll stops automatically after this fires.
  onLeave: (cursor: { x: number; y: number }) => void
  intervalMs?: number
}

// Start a cursor-position poll while a drag is in flight. Returns a
// stop function the caller MUST invoke in dragend (and any teardown
// path) to guarantee the poll dies even if `isDragging` is still
// returning true.
export function startDragOutPoll(opts: DragOutPollOptions): () => void {
  const interval = opts.intervalMs ?? DEFAULT_POLL_MS
  let stopped = false
  const stop = (): void => {
    stopped = true
  }
  const tick = async (): Promise<void> => {
    if (stopped) return
    if (!opts.isDragging()) {
      stopped = true
      return
    }
    const { outside, cursor } = await isCursorOutsideMainWindow()
    // Re-check after the async hop - dragend may have cleared the ref
    // or stop() may have fired while we were awaiting Tauri. Honor the
    // latest state so we don't double-fire a pop-out after cleanup.
    if (stopped || !opts.isDragging()) return
    if (outside && cursor) {
      stopped = true
      opts.onLeave(cursor)
      return
    }
    setTimeout(tick, interval)
  }
  // First tick is also delayed - cursor is still over the source row
  // on the dragstart frame by definition, no point checking yet.
  setTimeout(tick, interval)
  return stop
}
