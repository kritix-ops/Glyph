# Split panes per tab

Date: 2026-05-18
Status: steps 1-5 landed. Acceptance gate remaining: Hebrew/IME 60-second-drag QA on Windows WebView2.

## Goal

Let any tab hold a nested layout of independent Claude sessions. Each pane
runs its own `claude --output-format stream-json` subprocess with its own
transcript, composer, working directory, account, and model. Splits can be
vertical or horizontal and can recurse (capped at depth 3 in v1). The tab
itself becomes a name + a layout container; no per-tab state lives outside
the panes.

## Background

Today each tab in Glyph is exactly one Claude session — `Session` in
[src/App.tsx:239-354](src/App.tsx#L239-L354) — and the UI renders one shared
`<main>` + `<Composer>` switched by `activeUid`. The backend already routes
events by `session_uid`, so the per-pane subprocess model is a small step
from where we are; the hard part is the React side: the chat surface, the
right toolbar, the workspace band, voice routing, slash dispatch, and the
keyboard layer all read implicitly from "the active session." That code is
spread across a 17k-line `App.tsx` monolith.

This decision was pressure-tested with the LLM Council on 2026-05-18.
Locked product shape (user choices): each pane independent, fully nestable,
no inheritance from the tab. The council's job was the engineering plan.

## Decision

Build it in five sequenced steps, each shippable on its own, picking the
forks the council converged on:

- **Data model:** Tab wraps pane uids; panes live in a flat
  `panes: Record<PaneId, Pane>` map; the tree references ids. (`Pane` is
  the current `Session` interface, kept under that name to avoid a
  multi-thousand-line monolith rename — the type alias `Pane = Session`
  is enough.)
- **Layout tree:** N-ary `Container(dir, children[], ratios: number[])`
  with normalized ratios. Close = `splice(i)` + renormalize. No degenerate
  same-direction-nested splits to collapse.
- **Drag-resize:** `react-resizable-panels`. Battle-tested, ARIA-correct,
  handles nesting; the existing sidebar pointer-capture pattern is
  single-axis and the wrong tool for recursive dividers on WebView2.
- **Focus:** one `activePaneId` per tab. Three semantic roles
  (keyboard focus, voice target, stream-render target) all derive from it
  with explicit fallback rules — see Design below.
- **Keybindings:** `Alt+Arrow` to move focus, `Alt+Shift+Arrow` to split,
  `Alt+W` close pane, `Alt+Z` toggle zoom. **Not** `Ctrl+\`` — that chord
  is owned by VS Code/Cursor/JetBrains' integrated terminal and our
  target user has it in muscle memory.
- **Backend:** add a `PaneRegistry` keyed by `pane_uid` with explicit
  kill + grace window on tab/window/app close and on pane close mid-stream.
- **Persistence:** add `schemaVersion: 2`; migrate v1 (flat `sessions[]`)
  to v2 (`tabs[]` + `panes{}`) on read; write v2 with a backup of the v1
  file kept for one release.

## Alternatives considered and rejected

### Data model A — rename `Session` → `Pane`, `Tab` owns the tree

Theoretically the cleanest: one source of truth, tree owns its leaves. The
council's First Principles voice picked this. **Rejected** because the
17k-line `App.tsx` references `Session` in hundreds of implicit places ("the
current session," "this session's composer," etc.) and a flag-day rename is
exactly the kind of refactor that ships latent "voice went to the wrong
pane" and "slash command ran in the closed pane" bugs for months — the
Contrarian's exact warning. The chosen path (B) lets us keep the existing
`Session` references working as we incrementally route through
`activePaneId`.

### Data model C — flat list with parent pointers on leaves

Inverts the cost of the most common operation (split rotation, close
reflow). Rejected on First-Principles grounds.

### Binary layout tree

`Node = Leaf | Split(dir, ratio, left, right)`. Simpler recursion in
isolation. **Rejected** because every "three panes in a row" becomes a
nested same-direction `Split(H, Leaf, Split(H, Leaf, Leaf))` that has to be
detected and collapsed on every resize and close. That collapse logic is
where the bugs live. N-ary containers (`Container(dir, children[])`) make
"siblings share a direction" structural, not enforced.

### Hand-rolled pointer-capture resize

Mirrors the existing right-sidebar drag at
[src/App.tsx:12028-12127](src/App.tsx#L12028-L12127). **Rejected** because
nested dividers on Windows WebView2 with per-line RTL detection is exactly
the wrong place to write our own resize library.

### Speculative agent-fleet headroom (`Pane.subscribesTo`, broadcast groups, presets, roles)

The council's Expansionist voice argued the pane tree is the substrate for a
multi-agent IDE and we should reserve fields for pane-to-pane subscriptions
now. **Rejected** on YAGNI grounds (four of five peer reviewers flagged
this as the biggest blind spot). Every reserved field is a future migration
and a confusion surface; the abstractions we'd reserve today won't match
the shape the actual usage demands. Build the layout primitive cleanly and
add the agent surface as a separate concern when one usage pattern actually
emerges.

### `Ctrl+\`` to cycle panes

The original suggestion. **Rejected** on Outsider grounds: VS Code, Cursor,
Windsurf, and JetBrains all bind this chord to the integrated terminal. A
Glyph user is by definition an AI-coding-tool user. Use `Alt+Arrow`
(Windows Terminal style) for directional movement — cycle-only is a tmux
idiom non-tmux users don't recognize.

### "Fully independent panes" — re-litigated, resolved

The initial locked product decision said new panes inherit nothing. The
council was unanimous that this was a usability mistake: every reference
app (VS Code editor groups, Warp, iTerm2) inherits the splitting pane's
cwd and profile, because forcing a 15-second re-pick on every split kills
the tmux feel the feature is trying to deliver. **Resolved 2026-05-18:**
when a pane splits, the new pane inherits **cwd + account + model + agent**
from the splitting pane by default. The toolbar is always one click away
to override any of them. The conversation transcript stays empty; only
configuration carries over. Settings exposes three independent toggles
(see Settings section) so users can flip any of them off if they want the
tmux-purity flow.

## Design

### Types (TypeScript)

```ts
type PaneId = string;
type ContainerId = string;
type TabId = string;

type Pane = Session;  // unchanged shape; alias for clarity

type LayoutNode =
  | { kind: 'leaf'; paneId: PaneId }
  | { kind: 'container'; id: ContainerId; dir: 'row' | 'col';
      children: LayoutNode[]; ratios: number[] };  // ratios.length === children.length, sum to 1

interface Tab {
  id: TabId;
  name: string;
  color?: string;
  pinned?: boolean;
  muted?: boolean;
  archivedAt?: number;
  layout: LayoutNode;       // always one root, leaf or container
  activePaneId: PaneId;
  zoomedPaneId: PaneId | null;  // when set, layout is hidden and only this pane renders
}

interface AppState {
  tabs: Tab[];
  activeTabId: TabId;
  panes: Record<PaneId, Pane>;
  schemaVersion: 2;
}
```

The invariant: `Object.keys(panes)` equals the set of `paneId`s reachable
from any tab's `layout` tree. A single `assertLayoutInvariant(state)` runs
in dev builds after every state mutation.

### Layout operations (pure functions)

- `splitPane(tab, paneId, dir, position: 'before' | 'after'): Tab`
- `closePane(tab, paneId): Tab | null`  // returns `null` when last pane closes (= close tab)
- `setRatios(tab, containerId, ratios): Tab`
- `setActive(tab, paneId): Tab`
- `toggleZoom(tab, paneId): Tab`

All operate on the tree, none touch the panes map directly. Pane content
mutates through the existing `setSessions(prev => prev.map(...))` pattern,
just keyed by `paneId` instead of being looked up via `activeUid`.

### Rendering

- `<TabContent tab activePaneId>` renders either the zoomed pane (if any) or
  recursively walks the layout tree.
- `<ResizableLayout node>` recurses: leaf → `<PaneSurface pane={panes[paneId]} />`;
  container → `<PanelGroup direction={node.dir}>` from `react-resizable-panels`
  with one `<Panel defaultSize={ratio * 100}>` per child wrapping another
  `<ResizableLayout>`, and `<PanelResizeHandle>` between siblings.
- `<PaneSurface pane>` is the extracted current chat surface (transcript +
  composer + per-pane toolbar). Same code as today, props instead of
  `active` global.

Each pane gets a header strip (model chip + cwd chip + account chip + close
button) and a 1px accent border when it's the active pane. Outsider's
"10-second test" — the focused pane must scream, every pane must label
itself.

### Focus semantics — the three roles of `activePaneId`

The council flagged "active pane" as actually three concepts. Resolved:

| Role                  | Source                                    | Fallback                             |
|-----------------------|-------------------------------------------|--------------------------------------|
| Keyboard focus        | Last clicked pane / last `Alt+Arrow` move | First leaf in tree on tab switch     |
| Voice dictation       | `activePaneId` at chord-press moment      | Locked for the duration of dictation |
| Stream-event render   | Always the pane the message was dispatched from | N/A (event carries `pane_uid`)  |

If the active pane is closed: focus moves to its rightmost sibling, or the
parent's next sibling if none, or the previous tab if none.

If a pane is mid-stream and the user closes it: send a `cancel_session`,
wait 500ms grace, then `kill` the subprocess.

### Backend supervisor

Rust adds `PaneRegistry { panes: HashMap<PaneUid, PaneHandle> }` where
`PaneHandle = { child: Child, started_at, last_event_at }`. Hooks:

- on pane close → graceful shutdown + 500ms grace + force kill
- on tab close → close every pane in the tab in parallel
- on window close / app exit → drain the registry
- on app crash → orphan recovery on next launch via PID file in
  `app-local-data/glyph/pane-registry.json` (cleanup leftover `claude`
  processes whose PIDs we own)

Windows note: no SIGTERM. Use the existing graceful-cancel IPC, then
`Child::kill()` as the hammer. Test on Windows specifically — the council
flagged this as untested ground.

### Persistence migration

```
v1 shape:  { sessions: Session[], activeUid: string, ... }
v2 shape:  { schemaVersion: 2, tabs: Tab[], activeTabId: string, panes: Record<PaneId, Pane> }
```

Migration: each v1 session becomes a v2 tab with a single-leaf layout, the
session becomes the pane. Tab name = session title. Tab color = session
color. ActiveTabId = the v1 activeUid's tab. Pre-migration file is backed
up to `<store>.v1.bak` and kept for one release. Resume flow
(per `project_glyph_resume_pending.md`) reads via the migrator so v1
archives still work.

### v1 cuts (kept simple, ship-or-revisit)

| Feature                          | v1     | Why cut                                      |
|----------------------------------|--------|----------------------------------------------|
| Drag-to-detach pane into new tab | Cut    | Drag-and-drop on WebView2 is its own week    |
| Zoom-one-pane-to-fullscreen      | **Keep** | Council was unanimous: this is the escape hatch |
| Synced scrolling across panes    | Cut    | No clear use case yet                        |
| Drag-to-reorder siblings         | Cut    | Split + close covers 90% of layout edits     |
| Nesting depth > 3                | **Cap at 3** | Hard cap prevents the 5-pane maze; reduces render load |
| Per-pane mute / unread / color   | Inherit from tab in v1 | Pane-level controls = clutter |

## Security

(Per global rule 13.)

- **Subprocess scope:** every pane runs `claude` in its own pane's cwd, with
  its own account credentials. No pane can read another pane's session
  files because they're isolated by account dir (existing per-account
  isolation from v0.6 holds). Each pane's `--add-dir` list stays scoped to
  that pane.
- **Process control:** the supervisor owns the right to send `cancel` /
  `kill` to a subprocess. The renderer cannot kill arbitrary PIDs — only
  panes registered in `PaneRegistry` keyed by `pane_uid` are addressable.
- **Crash isolation:** wrap `<PaneSurface>` in a per-pane React error
  boundary so one pane's render error doesn't unmount the whole tab.
- **Persistence backup:** the v1 backup file is written to the same
  app-local-data dir, same perms; no new attack surface.
- **No client-trust changes:** the existing rule that the renderer never
  drives Claude CLI args directly stays — Rust still constructs all CLI
  invocations.

Verified against current best practice via Context7 before shipping: query
`react-resizable-panels` for the current API + recommended patterns; do not
guess based on training-data memory.

## Observability

(Per global rule 14. This is non-negotiable.)

Every meaningful action ships with namespaced `console.info('[panes ...]', { ... })`
from day one. Concrete log surface:

- `[panes split] { tabId, paneId, dir, position }` — split fires
- `[panes split:done] { tabId, newPaneId, ratios }` — tree mutated
- `[panes close] { tabId, paneId, hadStream }`
- `[panes close:done] { tabId, surviving, newActivePaneId }`
- `[panes focus] { tabId, from, to, source: 'click' | 'kb' | 'tab-switch' | 'fallback' }`
- `[panes resize] { containerId, ratios }` — at drag end, not on every move
- `[panes zoom] { tabId, paneId, on: boolean }`
- `[panes voice] { tabId, paneId, action: 'lock' | 'route' | 'release' }`
- `[panes layout:invariant-fail] { tabId, reason, tree }` — dev only, throws

Rust mirrors:

- `log::info!("[panes spawn] pane={} cwd={} account={}", ...)`
- `log::info!("[panes kill] pane={} reason={} graceful={}", ...)`
- `log::warn!("[panes orphan] pid={} action=reaped", ...)`
- `log::info!("[panes registry] active={} memory={}MB", ...)` on every state change

Acceptance: when something silently fails, the user pastes the console
lines and we can point at the exact step that broke. No "X did nothing"
without log evidence.

## Settings

(Per global rule 15. Walk through what should be user-controllable.)

Add a new **Panes** group in Settings, placed below the existing
**Workspace** group:

| Setting                       | Default               | Why exposed                                  |
|-------------------------------|-----------------------|----------------------------------------------|
| New pane inherits cwd          | on                    | Outsider's point — kills the 15-sec re-pick  |
| New pane inherits account      | on                    | Same                                         |
| New pane inherits model        | on                    | Same                                         |
| Confirm before closing pane    | only if streaming     | Prevents accidental loss mid-task            |
| Max nesting depth              | 3 (locked in v1)      | Future setting; greyed in v1                 |
| Pane header strip             | "compact" / "labels" / "off" | Density preference                  |
| Keybinding overrides          | defaults              | Power users will want their own              |

Settings *not* exposed in v1 (with reasons):

- Sync scrolling across panes — not built
- Default split direction — fine to default to "follow the long axis" of the parent
- Pane border color — uses theme accent, no need to fragment

If a future version of Glyph builds an agent-fleet feature, the Panes
settings group is the natural home for "broadcast input to selected panes"
etc.

## Step-by-step execution order

Each step is a separate commit. Each step is shippable on its own. No step
introduces a behavior the user can see until step 3.

1. **Extract `<PaneSurface>` from `App.tsx`** with zero behavior change.
   Pure refactor: today's chat surface + composer + toolbar moved into a
   component that takes a `pane: Pane` prop and emits the same events.
   `active` global stays. *Goal: make the surface a prop-driven leaf.*
2. **Introduce `Tab` + `LayoutNode` types**, single-leaf layout per tab.
   Derive `tabs: Tab[]` at runtime from `sessions[]` (every session wraps
   in a `{ kind:'leaf', paneId: session.uid }` layout). *Goal: ship the
   runtime contract.* **Persistence migration deferred to step 3** —
   resolved 2026-05-19: with single-leaf-only layouts there's no
   pane-tree data worth versioning yet, and the migration is high
   blast-radius (could corrupt `state.json`). Moving it under step 3
   keeps it co-located with the first actual split.
3. **Add `splitPane` / `closePane` / `setRatios` with `react-resizable-panels`,
   plus persisting the layout overrides.** Split depth capped at 1 in v1
   (no nested splits — step 4). Right-click the workspace pill →
   "Split right" / "Split down" / "Close pane." Persistence: Rust already
   uses `serde_json::Value` for the whole payload (lib.rs:645-703), so
   the `tabLayouts` field round-trips automatically — *no Rust change
   needed*. The plan's planned `#[serde(flatten)] extra` pattern turned
   out to be unnecessary; the same plan's "v1 backup file" is also
   unnecessary because the change is purely additive (`sessions[]` shape
   unchanged, new fields ignored by older clients). *Goal: first
   user-visible split + splits survive restart.*

   Shipped in three sub-commits:
   - **3a:** real tabLayouts state slot + `<ResizableLayout>` walker +
     click-to-focus. Behavior-neutral; no UI to make a split yet.
   - **3b:** `splitActivePane` / `closeActivePane` + pane-actions context
     menu + active-pane border. `parentTabId` on Session discriminates
     secondaries so they don't appear as tabs in the strip.
   - **3c:** persistence — tabLayouts in save payload + hydrate on load
     + orphan-promote defense for stale parentTabId.
4. **Recursion + focus + Alt+Arrow keybindings + zoom.** Cap depth at 3.
   Active-pane border. Per-pane header strip. *Goal: feature complete.*
5. **Voice routing + Rust supervisor + orphan recovery + Hebrew/IME QA pass.**
   Acceptance gate: depth-3 + 4 concurrent streaming panes + Hebrew composer
   survives a 60-second resize drag without dropping focus or jittering
   bidi. *Goal: production-ready.*

## Hidden costs not to forget

(From the council's day-eater list.)

- Voice routing assumes one active session per tab; threading
  `activePaneId` through dispatch + partial-transcript + language-detect
  state is ~half a day.
- IME mid-Hebrew composition + per-line bidi + pane focus changes is the
  real bug nest. Budget a day for QA on Hebrew composer behavior across
  splits.
- 4 concurrent `claude --output-format stream-json` subprocesses pipe into
  one WebView2 main thread. Need rAF coalescing per pane before depth-3
  feels good on Windows.
- Subprocess cost (rule 8 trigger): 4–8 concurrent billed Claude sessions
  per tab. Surface a running per-tab cost chip so users know what's
  spending. Rate limit risk: per-account rate limits will hit fast in a
  4-pane single-account tab; the existing per-pane account picker mitigates
  this if inheritance is on.

## Acceptance criteria

- Existing single-pane behavior unchanged after step 1 and step 2 (no
  visible diff, no perf regression).
- After step 3, a user can right-click → Split right and see two
  independent panes streaming side by side, each with its own composer.
- After step 4, `Alt+Arrow` moves focus, `Alt+Z` toggles zoom, depth is
  capped at 3.
- After step 5, a depth-3 layout with 4 streaming panes survives a
  60-second resize drag while a Hebrew composition is in flight, with
  zero focus loss and no bidi flicker.
- Closing a tab with 6 panes leaves no orphaned `claude` processes on
  Windows (verified via Task Manager / `tasklist`).
- v1 archives still open via `/resume`.

## Risks left on the table

- Drag-to-detach is a likely v2 request that B-shaped data (flat panes
  map) accommodates trivially. No data model change needed when we add it.
- Multi-window: out of scope. v2 work.
- Cross-pane diff view / pane-to-pane subscriptions: deliberately not
  reserved. If the use case materializes, that's its own plan.
