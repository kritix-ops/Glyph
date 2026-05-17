# Right-side sessions sidebar (mirror of left, opens outward)

Date: 2026-05-16
Status: M1–M4 shipped (2026-05-16) with content search added beyond plan;
        a small punch list of deferred items remains (see end).

## Goal

Add a second collapsible sidebar on the right side of the Glyph window that
lists chat sessions, ChatGPT/Gemini/Claude-style. The new sidebar opens and
closes with the same lockstep CSS + Rust window-grow animation as the existing
left (file-tree) sidebar — same duration, same easing, same outward-growth
behavior, just mirrored to the right edge.

The sidebar is the single visible surface for three problems Yoav wants
solved at once:

1. **Resume past Claude work that lives outside Glyph.** Sessions Claude Code
   wrote to `~/.claude/projects/<encoded-cwd>/*.jsonl` from earlier terminal
   sessions. This is the pending `/resume` Option A from prior conversations —
   the sidebar becomes Option A's UI, not a separate feature.
2. **Recover sessions closed inside Glyph.** The existing 100-cap in-memory
   archive surfaces here as a permanent, browsable view instead of being
   invisible.
3. **Browse and organize all past AI history.** Search by title, pin to top,
   color-code, mute, time-group (Today / Yesterday / This Week / Older).

Council ran on this and unanimously flagged the original framing as
over-scoped for n=1 (Yoav is the only user today). Yoav overrode the
council recommendation to pick one of the three; this plan honors the
override by phasing the build so we de-risk each problem in order rather
than shipping all three in one PR.

## Constraints

- Must mirror the existing left-sidebar open/close behavior bit-for-bit:
  `glyph_animate_sidebar_resize` at 60 Hz with `ease_out_cubic`, lockstep
  CSS transition, same `SIDEBAR_ANIM_MS = 200`. Initial right-sidebar
  width is **288 px** (slightly wider than the 256 px file tree, common
  ChatGPT-style proportion, leaves room for longer Hebrew titles).
- Right sidebar is **user-resizable** by dragging its inline-start edge.
  Width clamps to `[200, 600]` px. Chosen width persists across launches.
  Resizing maintains the same outward-growth invariant as open/close:
  chat content keeps its pixel width, the window itself grows/shrinks.
- Cannot escape the monitor's right edge — if window is flush right,
  grow leftward (degenerate-case mirror of the existing left-sidebar logic).
- Cannot grow past a right-docked taskbar or onto a secondary monitor
  unless the window already straddles them.
- App.tsx is already ~13k lines (`src/App.tsx:6334` for the left sidebar,
  `src/App.tsx:4322` for the tab strip). The new sidebar lives in its own
  sibling file `src/RightSidebar.tsx` from commit one — no inline.
- Hebrew is the primary UI direction. RTL must not flip the two sidebars'
  physical positions: left sidebar always visually left, right sidebar
  always visually right. The Hebrew label for the new surface is
  **"היסטוריה"** (history) — one word, used everywhere, no mixing with
  "שיחות" / "סשנים" / "ארכיון".
- Sidebar open/closed state does **not** persist across launches. Both
  sidebars start closed on launch, matching the existing left-sidebar
  behavior. Width, however, *does* persist (user's last drag-resize is
  remembered).
- `~/.claude` files are READ-ONLY from Glyph's side. We never write back.
- All session metadata Glyph owns (color, mute, pin, manually-renamed
  title) lives in Glyph's own store, keyed by `(source, identifier)` —
  never written into `~/.claude` files.
- Cost: zero. No paid services touched.

## Approach (chosen)

**Phased build, four milestones.** Each milestone is a shippable PR on its
own. Council's Executor critique was correct that bundling everything is the
fastest way to ship the polished mistake; council's Expansionist case for
the unified surface stands only if the foundation is proven.

### Milestone 1 — Lockstep proof, empty rail (≈ 4 hours + portrait-monitor harness)

Mirror the existing left-sidebar mechanic to the right edge. No data, no
list, no menus. Fixed width 288 px (resize comes in M1.5). Just prove the
animation works on the right without breaking, on Yoav's dual-monitor +
portrait-secondary setup which the council named as the highest-risk case.

**Pre-M1: Rust telemetry harness.** Before wiring any UI, add a Rust
debug command `glyph_dump_monitors()` that logs `currentMonitor()`,
`availableMonitors()`, and the work-area rect (taskbar-aware) for the
current window position. Yoav runs it once with the window on the
primary, once on the portrait secondary, once straddling. We use those
numbers to write the clamp math instead of guessing about DPI / aspect
boundaries. Logged under `[glyph monitor-debug]`. Stays in the codebase
after M1 ships — useful diagnostic.

- Add `RIGHT_SIDEBAR_INITIAL_WIDTH = 288` constant and `rightSidebarOpen`
  state next to `sidebarOpen`. (The width becomes mutable in M1.5; in M1
  it's a hard 288.)
- Add `rightwardGrowthRef = useRef(0)` mirror of `leftwardGrowthRef`.
- Add `toggleRightSidebar` `useCallback` mirror of `toggleSidebar`.
- Right-edge toggle button in JSX, mirror of the existing left edge
  (small `>` chevron flush to the window's right edge when closed).
- Extend `glyph_animate_sidebar_resize` Rust command to accept a `side:
  "left" | "right"` parameter, OR add a sibling `glyph_animate_right_sidebar_resize`.
  Use side-parameter approach — fewer command surfaces, easier to keep in
  sync. The math diverges per side:
  - Left (existing): grow leftward = `min(width, outerX - monitor.left)`,
    rest grows rightward.
  - Right (new): grow rightward = `min(width, monitor.right - (outerX + outerW))`,
    rest grows leftward.
- Bump the existing generation-counter (`src-tauri/src/lib.rs:2256` area) to
  abort in-flight animations for either side when superseded.
- Render an empty `RightSidebar.tsx` panel: just the chrome (title bar with
  "היסטוריה" + a close `×` button), nothing inside.
- Logs from line one (see Observability below).

**Acceptance for M1:** Open / close cycle works on (a) window mid-screen
on primary, (b) window flush right of primary, (c) window straddling
primary↔portrait-secondary seam, (d) window fully on portrait secondary,
(e) window near the secondary's rotated edges. Both sidebars open/close
simultaneously without visual conflict. CSS transition and Rust animation
end on the same frame within ±1 frame budget (logged via the
`lockstep drift` event below).

### Milestone 1.5 — Drag-resize the right sidebar

Adds user-resizable width with persistence. Was an Open Question in the
draft plan; resolved to "resizable." Split from M1 so the lockstep
foundation lands first.

- Drag handle as a 4 px-wide vertical strip on the inline-start (left in
  LTR, right in RTL — but the right sidebar is always visually right, so
  this is "left edge of the right sidebar" in physical terms). Cursor
  becomes `col-resize` on hover.
- On `pointerdown`: capture pointer, log `[glyph right-sidebar resize]
  start` with current width.
- On `pointermove`: compute new width = `clamp(currentWidth + delta, 200, 600)`.
  Apply via Rust IPC every frame (rAF-throttled) using the same
  `glyph_animate_sidebar_resize` command but with `mode: "instant"` (no
  easing — we want it to track the pointer exactly). The Rust command
  gets a new `mode` parameter: `"animate" | "instant"`.
- On `pointerup`: log `[glyph right-sidebar resize] done` with final
  width, persist to Glyph's settings store via `save_session_state`
  (extend the schema with `rightSidebarWidth: number`). Restore the
  pointer.
- On launch, the right sidebar reads its width from settings; if absent,
  defaults to 288.
- Outward-growth invariant: dragging the handle *outward* (wider)
  triggers window growth rightward (or leftward if flush right) — same
  math as open/close, just continuous. Dragging *inward* (narrower)
  shrinks the window. Chat content always keeps its pixel width.
- Generation counter: a resize drag bumps the counter the same way an
  open/close does, so a click on the toggle mid-drag cleanly supersedes
  the drag.
- Escape during drag → cancel, restore start width.
- Double-click on the handle → reset to 288.

**Acceptance for M1.5:** Drag is smooth at 60 Hz on the portrait-secondary
monitor. Width persists across app restart. Clamp at 200 and 600 holds.
Outward growth invariant holds (chat doesn't shift during drag).

### Milestone 2 — Glyph archive list inside the rail

Read the existing in-memory `archived` slice of `sessions` state
(`src/App.tsx:8387`) and render it as a flat reverse-chronological list.

- Each row: title (auto-detected RTL/LTR per line via existing
  `detectDir`), timestamp (relative — "5 דקות", "אתמול"), unread dot,
  color stripe on the inline-start edge.
- Click = **focus the tab if a session with this `uid` is already open,
  else open a new tab** (see Open questions §1 below — this overrides
  Yoav's earlier "always new tab" choice based on council finding).
- Right-click row = Tauri `Menu.popup()` per memory rule "Native menus
  only." Items: rename, color, mute, duplicate, pop-out, **un-archive
  (open)**, delete from archive. Mirrors the tab-strip menu at
  `src/App.tsx:12510-12658` so a row and a tab feel identical when
  right-clicked.
- Empty state when archive is empty: a single Hebrew sentence,
  `"השיחות הסגורות שלך יופיעו כאן."` ("Your closed chats will appear here.")
- No search yet, no grouping yet, no pin yet.

### Milestone 3 — `~/.claude` reading + dedupe

Add Claude's native sessions as a second source. **This shares plumbing
with `/resume` Option A** — same Rust command reads the same files. Build
once, use twice.

- New Rust command `glyph_list_claude_sessions(project_cwd: String) ->
  Vec<ClaudeSessionMeta>`. Reads `~/.claude/projects/<encoded-cwd>/*.jsonl`.
  Only the first ~50 lines of each file (enough for title heuristic), not
  the full file — files can be 600k+ tokens.
- Heuristic title: first user message's first 60 characters, or the
  Claude-assigned `sessionId` short-form if no user message exists.
- `ClaudeSessionMeta { sessionId, projectCwd, filePath, firstUserPreview,
  firstTimestamp, lastTimestamp, messageCount }`.
- **Dedupe rule:** if a Glyph archive entry has `claudeSessionId === meta.sessionId`,
  show ONE row with Glyph's title + color + pin overriding Claude's
  heuristic title. Glyph metadata wins; Claude is the substrate.
- **Default scope: current project only, with a toggle for all projects.**
  Sidebar lists sessions from `~/.claude/projects/<encoded-cwd-of-current-Glyph-cwd>/`
  by default. A small toggle button at the top of the rail (icon + label
  "כל הפרויקטים" / "all projects") expands the source to every directory
  under `~/.claude/projects/`. When in all-projects mode, each row shows
  the project name (decoded from the directory name) as a small subtitle
  below the title so contexts don't mix invisibly. The toggle state
  resets to "current project" on each launch (no persistence — opt-in
  per session).
- Section header in the list visually separates "פתוחות לאחרונה" (recently
  open — Glyph archive) from "מהמערכת" (from Claude). Council unanimous:
  do NOT pretend the two sources are one unified pool; the ownership
  difference matters and users will hit it eventually.
- Click on a Claude-owned row → spawn a new tab that resumes via
  `claude --resume <sessionId>` per memory rule "SDK lag lesson" (spawn
  CLI directly, parse stream-json).
- Refresh strategy: read on sidebar open + on `fs::watch` events
  (debounced 500ms). Never on every keystroke.

### Milestone 4 — Search + time grouping + pin/star

Cheapest features last so we don't gold-plate before the core works.

- Search box at the top of the rail. Substring match against title +
  `firstUserPreview` only. In-memory index built on sidebar open.
  **Not full-text across messages** — council unanimous, jank generator
  for n=1.
- Search input gets focus on `Ctrl+K` when the sidebar is open.
- Time grouping headers within each section: "היום" / "אתמול" / "השבוע" /
  "ישן יותר" (Today / Yesterday / This Week / Older).
- Pin/star: toolbar icon on each row toggles pinned state. Pinned rows
  float to a "מוצמדות" (pinned) section at the very top of the rail,
  above the section split. **Pinned rows never count against the
  100-cap eviction policy** — council caught the silent-data-loss
  collision; we explicitly hold pinned items immune.
- Pin storage: Glyph-owned sessions store `pinned: true` in the existing
  archive metadata. Claude-owned sessions store the pin in a sibling map
  `claudePins: { [sessionId]: { pinnedAt: ISO } }` persisted via the
  same Rust `save_session_state` command. If the `.jsonl` file
  disappears, the pin auto-evicts on next read.

## Alternatives rejected

**Alt 1 — single PR, all features, council ignored.**
Rejected. Council unanimous that the duplicate-surface critique and the
unknown-format risk mean a single-PR build will surface bugs that a
phased build catches cheaply. Yoav overrode picking one of the three
problems, but didn't override the phasing discipline.

**Alt 2 — flat unified list with per-row badge ("Glyph" / "Claude").**
Rejected. The Contrarian's "unified chronological list is a UX lie" is
correct — even with a badge, the lazy user (rule 10) won't read the
badge and won't understand why renaming one row sticks while another
silently fails to persist. Section headers force the ownership tier
to the eye immediately.

**Alt 3 — "Always open new tab" on click (the original choice).**
Rejected after council review. If the session is already open in a tab,
"always new tab" produces two tabs of the same conversation. The
Outsider and two reviewers independently flagged this. Replaced with
"focus if open, else new tab" (Option C from the original question).
This is a real change from Yoav's earlier pick — flagged in Open
questions §1 below for explicit confirmation.

**Alt 4 — `~/.claude` reading inside Milestone 1 or 2.**
Rejected. Format is undocumented and Anthropic-owned. Council:
"reliability hostage to a file format you do not control." We need
the lockstep to be proven first, then the in-house archive list, before
we touch foreign data. This is also why M3 is a separate milestone, not
a section of M2.

**Alt 5 — full-text search across all message bodies.**
Rejected for v1. Council unanimous: reading 600k-token jsonl files on
every keystroke is a jank generator. Titles + first-user-message
preview only. If full-text becomes a real need later, do it with a
build-time index, not live disk reads.

**Alt 6 — pin/color/mute available on Claude-owned sessions for free.**
Considered, partially adopted. Pin/color/mute live in Glyph's store,
keyed by Claude's `sessionId`. The orphaning risk the Contrarian
flagged is addressed by auto-evicting orphan keys on next `~/.claude`
read.

**Alt 7 — flip sidebars under RTL (logical right = visual left in RTL).**
Rejected. Yoav explicitly chose "always visually right." Council
agreed this is a defensible rule, but flagged that "history on the
right" reads backwards to Hebrew users because Hebrew text begins on
the right. The mitigation is the Hebrew label — we name it "היסטוריה"
(history of past work), and the visual fact that the file tree is on
the left and history is on the right matches the physical-mirror
intent, not Hebrew text direction. Documented here so a future
reviewer knows it was discussed, not overlooked.

**Alt 8 — fixed 256 px width, no drag-resize.**
Rejected. Yoav picked "resizable" explicitly. The draft plan called
this v1.1 punt-worthy because of the extra plumbing (drag handle,
persisted width, continuous-mode Rust IPC); the user override pulls it
into v1 as Milestone 1.5. Documented so the scope expansion is traceable
to a deliberate decision, not feature creep.

## Files touched (planned, will update as PRs land)

- **M1 only**
  - `src-tauri/src/lib.rs` — extend `glyph_animate_sidebar_resize`
    with a `side: "left" | "right"` parameter, keep generation counter
    spanning both sides. Mirror the leftward/rightward growth math.
  - `src/App.tsx` — add `rightSidebarOpen` state, `rightwardGrowthRef`,
    `toggleRightSidebar` callback, right-edge toggle JSX. Wire into
    existing layout container.
  - `src/RightSidebar.tsx` — **new file**, sibling of the existing
    inlined Sidebar component. Empty panel for M1, fills out in M2-M4.
  - `src-tauri/capabilities/default.json` — no change; the existing
    `core:window:allow-set-size` and `core:window:allow-set-position`
    cover both sides.

- **M1.5**
  - `src/RightSidebar.tsx` — drag handle JSX, pointermove handlers,
    width state.
  - `src-tauri/src/lib.rs` — extend `glyph_animate_sidebar_resize` with
    a `mode: "animate" | "instant"` parameter so the same command serves
    both open/close (animated) and drag-resize (instant tracking).
  - `src/App.tsx` — read persisted width on launch, plumb it into the
    initial layout calculation.
  - Settings schema — add `rightSidebarWidth: number` (persisted via
    existing `save_session_state` Rust command).

- **M2**
  - `src/RightSidebar.tsx` — render archived sessions list.
  - `src/App.tsx` — wire archive-read prop, focus-if-open click handler.

- **M3**
  - `src-tauri/src/lib.rs` — `glyph_list_claude_sessions` command,
    optional `fs::watch` debouncer.
  - `src-tauri/capabilities/default.json` — add `fs:scope-home`-style
    scoped permissions for `~/.claude/projects/**/*.jsonl` (read-only).
  - `src/RightSidebar.tsx` — sectioned rendering, dedupe.

- **M4**
  - `src/RightSidebar.tsx` — search input, grouping headers, pin column.
  - `src-tauri/src/lib.rs` — extend `save_session_state` to persist
    `claudePins` map.

## Observability

Per rule 14, namespaced console logs from line one of each milestone.

- `[glyph monitor-debug]` for the pre-M1 telemetry harness:
  - `dump` — `{ currentMonitor, availableMonitors, workArea, outerPos,
    innerSize, scaleFactor }`. Manually invoked to capture the
    portrait-secondary numbers.

- `[glyph right-sidebar]` for the rail itself:
  - `toggle start` — `{ opening: bool }`
  - `state before` — outer position, inner size, scaleFactor, sidebarPx
  - `grow` (open) — `{ sidebarPx, rightRoom, rightGrowth, leftGrowth,
    monitorRight }`
  - `shrink` (close) — `{ sidebarPx, rightGrowth being undone }`
  - `toggle done` — `{ opening: bool, elapsedMs }`
  - `resize failed, falling back to in-window toggle:` (error path)
  - `lockstep drift` — `{ cssEndMs, rustEndMs, diff }` — fires if the
    CSS transition end event and the Rust final tick differ by more
    than one frame.

- `[glyph right-sidebar resize]` for M1.5 drag-resize:
  - `start` — `{ startWidth, pointerX }`
  - `move` — `{ currentWidth, clampedTo: "min"|"max"|null }` (throttled
    rAF, only logs every ~5 frames to avoid flooding)
  - `done` — `{ finalWidth, elapsedMs, persisted: bool }`
  - `cancelled` — `{ reason: "escape"|"superseded" }`
  - `double-click reset` — `{ from, to: 288 }`

- `[glyph sessions archive]` for M2:
  - `list refresh` — `{ count, source: "in-memory" }`
  - `row click` — `{ uid, action: "focus-existing" | "new-tab" }`
  - `menu open` — `{ uid, items }`
  - `archive evict` — `{ uid, reason: "cap" | "manual" | "delete" }`,
    and explicitly logs `pinned: false` so a future bug where a pinned
    item gets evicted is visible at the moment it happens.

- `[glyph sessions claude]` for M3:
  - `read start` — `{ projectCwd, dir }`
  - `read done` — `{ files, parsed, errors, elapsedMs }`
  - `parse error` — `{ filePath, error, line }` (truncated to 200 chars,
    no message body content)
  - `dedupe match` — `{ glyphUid, claudeSessionId }`
  - `resume launch` — `{ claudeSessionId }`
  - `fs watch event` — `{ kind, path }`

- `[glyph sessions search]` for M4:
  - `query` — `{ q, matchedCount, elapsedMs }`
  - `pin toggle` — `{ source, identifier, pinned: bool }`
  - `pin orphan evict` — `{ source: "claude", sessionId,
    reason: "file gone" }`

- Backend mirror: every Rust command logs entry, exit, and any errors
  with `log::info!` / `log::warn!` under matching prefixes.

Per memory rule "Observability-first feature work" this is non-negotiable
and ships in M1's first commit, not retrofitted.

## Security

Per rule 13, planned in from day one rather than bolted on.

- **`~/.claude` is read-only.** Glyph never writes to that directory.
  Rust command has no mutating variant. Verified in code review at M3 PR.
- **Path traversal hardening.** When opening a Claude-owned `.jsonl`
  file, validate the resolved path is still under `~/.claude/projects/`
  before reading. Reject any path outside that subtree even if the
  encoded-cwd lookup produces one. Use `std::fs::canonicalize` +
  `Path::starts_with`.
- **Encoded-cwd injection.** The directory name is a function of the
  current working directory (e.g. `c--Projects-claude-terminal`). When
  Glyph computes this string to look up the project's session folder,
  the only input is `std::env::current_dir()`, not user-controlled text.
  Documented for future maintainers in a one-line code comment.
- **PII in logs.** Log lines truncate session titles to 60 chars and
  never log message body content. The "parse error" log redacts the
  raw line down to 200 chars with no message-content payload.
- **Capability surface.** `core:window:allow-set-size` and `core:window:allow-set-position`
  already exist for the left sidebar; no new capability for M1/M2/M4.
  M3 adds the minimum fs-scope permission needed to read `~/.claude`
  jsonl files — read-only, scoped, not the broad `fs:default`.
- **Failure modes.** If Anthropic changes the `.jsonl` schema, the
  parse error log fires, the affected file is skipped, the rest of the
  list still renders. The sidebar doesn't crash, doesn't half-empty
  silently — the section shows a count like "3 of 16 sessions could not
  be read" with a (?) tooltip explaining a Claude update may have
  changed the format and to file an issue.
- **Pinned-session orphan handling.** When a `.jsonl` file the user
  pinned is deleted by Claude (rotation, cleanup, manual delete), the
  pin auto-evicts on next read and logs `pin orphan evict`. No
  silent dangling pins.

## QA (mental walkthrough)

**Golden M1:** Window mid-screen at x=500, width=1000. Click right-edge
toggle. Lockstep CSS + Rust animation grows window to width=1256, x stays
at 500. Right sidebar slides in. Click close. Window shrinks back to
width=1000, x stays at 500. ✓

**Edge — window flush right, second monitor at right=2560:** Window at
x=1304, width=1256, rightmost edge at 2560. Open: `rightRoom = 0`,
`rightGrowth = 0`, `leftGrowth = 256`. Window grows leftward to x=1048,
width=1256+256. Chat shifts right; sidebar appears at right. Close:
shifts right by 256, shrinks 256 from left. Back to original. ✓

**Edge — right-docked Windows taskbar:** Taskbar reserves the rightmost
N pixels of the monitor work area. `currentMonitor()` reports the work
area, not the full monitor pixel rect. We use work-area right boundary,
not monitor right. Animation clamps correctly. ✓ (To verify on Yoav's
setup before M1 ships — known mismatch risk per council Reviewer 4.)

**Edge — both sidebars open simultaneously:** Window is now wider by
512 (256 left + 256 right). Animation must not race the two Rust generations.
The generation counter is shared, so the most recent IPC wins; if Yoav
clicks both toggles in quick succession, the second one supersedes the
first cleanly. Logs show this if there's a glitch.

**Edge — user drags window between open and close:** Mirror of the left-
sidebar behavior in the existing plan. Close shrinks by stored `rightGrowth`
regardless of where the user dragged the window — preserves their drag
intent.

**Edge — Tauri IPC throws (permission revoked, etc.):** Catch hits,
fall back to `setRightSidebarOpen((o) => !o)`. Sidebar still appears,
chat shrinks like the legacy in-window mode. Feature degrades gracefully.

**M1.5 golden — drag-resize on portrait secondary:** Window on portrait
secondary at landscape→portrait DPI transition. Open right sidebar (288 px).
Grab the drag handle, drag inward → width shrinks to 200 (clamp hits),
chat content holds its pixel width, window shrinks rightward. Drag
outward → width grows toward 600. At 600 it clamps and the cursor still
moves but width stops. Release. `done` log fires, width persists. Restart
app — sidebar opens at 600. ✓

**M1.5 edge — Escape mid-drag:** Drag from 288 toward 500, hit Escape
at 420. Width snaps back to 288. `cancelled` log fires with reason
"escape." No persistence write.

**M1.5 edge — toggle mid-drag:** Drag in progress at 350. User clicks
the close `×`. Generation counter supersedes the drag. `cancelled`
log fires with reason "superseded." Toggle close completes normally.
Sidebar reopens later at 288 (last drag was discarded, not persisted).

**M2 golden:** Archive has 5 entries. Open right sidebar → all 5
appear in reverse-chronological order. Click row 3 → tab strip focuses
the existing tab if open, else a new tab opens with that session's
messages restored. Right-click row 3 → native popup menu appears at
cursor with rename/color/mute/duplicate/pop-out/un-archive/delete.

**M3 golden:** `~/.claude/projects/c--Projects-claude-terminal/` has 8
`.jsonl` files. Three of them have `sessionId` matching Glyph-archived
entries (dedupe hits). Sidebar renders: section "פתוחות לאחרונה" with
5 Glyph entries (2 unique + 3 deduped showing Glyph's title), section
"מהמערכת" with 5 Claude entries (the 3 dedupes don't reappear).

**M4 golden:** Type "auth" in the search box → instant filter, results
count logged. Cmd+K opens search even when not focused. Pin one row →
moves to a "מוצמדות" section at the top. Delete that row's `.jsonl`
file from disk → next refresh logs `pin orphan evict` and the pin
disappears.

## Decisions (resolved 2026-05-16 with Yoav)

All five originally-open questions are now answered. Locked here for
future readers.

1. **Click behavior:** Focus if a tab is already open with this session;
   else open as a new tab. (Council pick — overrode Yoav's initial
   "always new tab" choice, confirmed in review.)

2. **Cross-project scope:** Current project only by default. A "כל
   הפרויקטים" (all projects) toggle at the top of the rail expands the
   source to every `~/.claude/projects/*/` directory. Toggle state
   resets to "current" on each launch (per-session opt-in). When
   showing all projects, each row gains a project-name subtitle so
   contexts don't mix invisibly.

3. **Open/closed state persistence:** Both sidebars start closed on
   each launch. Matches the existing left-sidebar behavior. No
   persistence for open/closed state.

4. **Initial width + resize:** 288 px on first launch (slightly wider
   than the 256 px file tree for longer Hebrew titles). User-resizable
   by dragging the handle on the sidebar's inline-start edge. Width
   clamps to `[200, 600]` px. Chosen width *does* persist across
   launches (so even though open/closed doesn't, the width Yoav prefers
   is remembered). Drag-resize implementation lives in Milestone 1.5
   so M1 can ship the lockstep proof on a fixed width first.

5. **Monitor setup:** Yoav runs dual-monitor with a portrait-orientation
   secondary — the worst case the council named explicitly. Pre-M1
   work: ship the `glyph_dump_monitors()` debug command, run it on all
   three positions (primary, straddling, portrait secondary), use the
   real work-area numbers to write the clamp math. The `[glyph
   monitor-debug]` log channel stays in the codebase post-M1 as a
   diagnostic for future window-physics bugs.

## Shipped (2026-05-16)

All four milestones plus an unplanned content-search extension landed in
a single afternoon. Each was verified live by Yoav on his actual
dual-monitor + portrait-secondary setup before the next milestone
started.

- **M1** — Lockstep proof on the right edge. `glyph_animate_sidebar_resize`
  extended with a `side: "left" | "right"` parameter; right-open math
  mirrors the left-flush-left degenerate case. New `glyph_dump_monitors`
  debug command. Empty `RightSidebar.tsx` rail in its own file (App.tsx
  not touched in the component tree). Right-edge toggle button.
  Caught + fixed mid-milestone: the Rust signature change went out
  before the TS call site was updated, breaking the left sidebar for
  ~30 seconds. Lesson saved.
- **M1.5** — Drag-resize. New `glyph_resize_sidebar_drag` Rust command
  applying synchronous SetWindowPos per pointermove. Shrinks undo
  accumulated leftward shift before trimming from the right edge so the
  invariant "chat keeps its pixel width" survives the whole drag range
  in both directions. Width persisted via `glyphSettings.rightSidebarWidth`
  with `[200, 600]` clamp; one-shot sync on first load. Escape cancels;
  double-click resets to 288.
- **M2** — Glyph archive list. Reverse-chronological flat rendering,
  color stripe via `border-inline-start`, relative-time formatting
  (`formatHebrewRelativeTime` — "אתמול" instead of "לפני יום אחד").
  Native context menu (Open / Pop out / Duplicate / Delete) via
  `Menu.popup()`, mirror of the tab-strip menu pattern.
- **M3** — Claude-native sessions from `~/.claude/projects/<encoded>/*.jsonl`.
  New `glyph_list_claude_project_sessions` + `glyph_list_all_claude_project_sessions`.
  Path-traversal hardening via `ensure_under_claude_projects` (rule 13).
  Click routes through focus-if-open → archive-dedupe → fresh-tab-with-
  resume + addNotice mirror of the existing ResumePickerModal text.
  Current-project default + scope toggle (session-scoped, no
  persistence per the resolved Open Question §2). Two-section list with
  the deferred decision documented: rename/color on Claude rows is
  out-of-scope because Glyph never writes to `~/.claude/projects/`.
- **M4** — Search + time grouping + pin/star.
  - Search box at the top of the rail, Ctrl+K focus dispatched via
    custom event when the sidebar is open (otherwise opens the command
    palette per existing behavior). Esc inside the input clears + blurs
    without bubbling to global Escape handlers.
  - Time grouping (היום / אתמול / השבוע / ישן יותר) within each
    section. Empty buckets hidden.
  - Pinned section at the top of the rail. Pin state on Glyph archive
    is the existing `pinned?: boolean` field; pinned items are immune
    to the archive cap via a new `capArchive` helper (replaces three
    `.slice(0, 100)` call sites). Pin state on Claude-native sessions
    is `glyphSettings.claudePins: Record<sessionId, { pinnedAt }>` so
    Glyph never writes to `~/.claude/`. Orphan eviction fires only in
    all-projects scope so cross-project pins aren't falsely dropped.
  - Section headers (`bg-gray-200` strip, `font-bold uppercase`)
    visually separated by Yoav's request mid-M4.
- **Beyond plan — content search.** Council had pushed back on full-
  text search ("jank generator for n=1"); Yoav overrode after seeing
  M4 working. Pragmatic compromise: bounded, lowercased server-side
  preview. New `extract_search_preview` Rust helper concatenates
  user + assistant text from a 128 KB head window, capped at
  `SEARCH_PREVIEW_CAP_BYTES = 16 KB` per session, lowercased once.
  React's `archiveMatches` walks the in-memory message array,
  `claudeMatches` does a single `.includes()` on the preview. No
  per-keystroke disk reads. Bounded by file head — misses content
  past the head window for very long conversations; flagged here so
  a future iteration can swap in a deeper index if needed.
- **Beyond plan — drag-out to new window.** Mirrored TabStrip's
  tear-off mechanic for both archive and Claude-native rows: refs
  track which row is being dragged; a document-level dragleave fires
  when `relatedTarget === null` (cursor crossed the window
  boundary), spawning a new Glyph window at the drag position.
  Archive popout removes the entry from `archivedSessions` (same as
  the existing right-click "פתח בחלון חדש"); Claude popout doesn't
  touch `~/.claude/projects/` (read-only). Custom drag ghost
  matches the tab strip's dark pill. `popOutArchived` got an
  optional `screenPos` parameter; new `popOutClaudeNative` /
  `handleDragOutArchive` / `handleDragOutClaude` callbacks route
  the drag event from the sidebar to the spawner.

## Deferred / next-up

Punch list of plan items that were deliberately not in scope for the
M1–M4 sprint, plus one limitation that surfaced during M3. Yoav directs
which (if any) comes next.

- **Inline rename of archive rows.** Plan listed it for M2; deferred
  because the inline-edit UI is its own design problem. The right-
  click "rename" on the tab strip still covers active sessions.
- **Color picker for archive rows.** Same M2 deferral, same reason.
  Active tabs cover the use case today.
- **`fs::watch` auto-refresh for `~/.claude/projects/`.** Plan said
  500 ms debounced refresh on filesystem events. Current behavior
  refetches on sidebar open + scope toggle. If Claude writes new
  JSONLs while the sidebar is open, you have to close + reopen (or
  toggle scope) to see them.
- **Decoded project name in all-projects subtitle.** Plan said
  "decoded from the directory name." Decoding is lossy (`-` could
  represent `\`, `/`, or ` `), so M3 shows the raw encoded form
  (`c--Projects-claude-terminal`). Acceptable but not pretty.
- **Deeper search index for very long conversations.** Content search
  only covers the head window (first ~10–15 turns typically). Search
  on the 50th message in a long session won't match. A deeper index
  would need either a fuller scan on sidebar open (slower, more
  memory) or a build-time index that updates on Claude file mtime
  change.
