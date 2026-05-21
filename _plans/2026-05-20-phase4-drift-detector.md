# Phase 4 — Feature drift detector + "מה חדש ב-Claude"

**Date:** 2026-05-20
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Draft for Yoav approval. Phase 3 (registry + L1 dispatcher) shipped earlier today; `[stream dispatch] key=…` logs confirm the new pipeline captures previously-silent events.

---

## Why now

Phase 3 surfaced the wire: every stream-json event now flows through one dispatcher with a normalized key. Phase 4 turns that capture into a **user-facing surface**: when Claude ships a new tool, slash command, MCP server, skill, plugin, or event type, Glyph notices the first time the model uses it and surfaces it in a single place (Settings → Claude Coverage → "מה חדש ב-Claude" / "What's new in Claude") with a status the user can toggle and dismiss.

## Goals

1. Glyph detects **first-sight** of any new tool, slash command, skill, plugin, MCP server, or stream-json event key — comparing every `system/init` payload (and every dispatched event key) against a persisted snapshot.
2. Each new item becomes a **Feature Gap** the user can see, status (`new` / `acknowledged` / `wont-do`), and dismiss.
3. A **top-bar pill** appears only when at least one `new` gap exists, named for the most recent one (per the master plan's Outsider critique: counter alone is meaningless).
4. The user can permanently silence a gap by marking it `wont-do` (it stays on disk so future sessions don't re-surface it).

## Non-goals (scoped down from the master plan)

- **No WebFetch changelog button.** Master plan calls for an opt-in `code.claude.com/changelog` scrape. Defer to Phase 4b — the URL shape is fragile and `system/init` already gives us authoritative drift data.
- **No version-mismatch startup warning.** Master plan put this in Phase 4; rescoping to Phase 5 since it's a separate UX (startup banner) and a separate signal source.
- **No free-text notes per gap.** Status dropdown is enough for v0.1; notes can come if the gap list grows past a handful of items.
- **No "Open docs" deep link.** We don't have a reliable Claude-docs URL pattern per tool yet. Defer.
- **No per-account snapshots.** One snapshot per Glyph install (under app-local-data). Multi-account drift is a small-percentage problem; revisit if it happens.

## Constraints

- Inherits everything from the master plan and Phase 3 plan.
- Persistence under `<app-local-data>/glyph/feature-snapshot.json` (current view) and `<app-local-data>/glyph/feature-gaps.json` (historical list with status).
- Settings keys under `harness.drift.*` extend the existing `harness` block from Phase 3.
- Observability-first: namespaced `[drift snapshot]` / `[drift diff]` / `[drift gaps]` logs from day one.

---

## Current state

- New pipeline in [src-tauri/src/dispatch.rs](../src-tauri/src/dispatch.rs) emits a normalized `EventKey` per line; ready to feed the snapshot.
- [src-tauri/src/lib.rs](../src-tauri/src/lib.rs) `handle_system` emits `sdk:system` with full `data` payload — `tools[]`, `slash_commands[]`, `skills[]`, `plugins[]`, `mcp_servers[]`, `agents[]`, `claude_code_version` all reachable.
- `glyph-settings.json` already has `harness.useNewPipeline` from Phase 3; we'll extend the same block.
- No snapshot or gap-store files exist yet.

---

## Architecture

### Rust: drift module ([src-tauri/src/drift.rs](../src-tauri/src/drift.rs), new)

Two on-disk shapes under `<app-local-data>/glyph/`:

**`feature-snapshot.json`** — last-seen state, overwritten on each diff:

```json
{
  "schemaVersion": 1,
  "lastUpdatedMs": 1779319800123,
  "claudeCliVersion": "2.1.142",
  "tools": ["AskUserQuestion", "Bash", "..."],
  "slashCommands": ["/clear", "/compact", "..."],
  "skills": ["claude-code-guide", "..."],
  "plugins": ["next-forge", "..."],
  "mcpServers": ["context7", "..."],
  "agents": ["Explore", "..."],
  "streamEventKeys": ["system/init/-/-", "assistant/-/text/-", "rate_limit_event/-/-/-", "..."]
}
```

**`feature-gaps.json`** — historical gap list, appended-to on every diff:

```json
{
  "schemaVersion": 1,
  "gaps": [
    {
      "id": "<uuid>",
      "detectedAtMs": 1779319800123,
      "kind": "tool",
      "name": "WebSearchExperimental",
      "status": "new"
    }
  ]
}
```

`kind` ∈ `tool` | `slashCommand` | `skill` | `plugin` | `mcpServer` | `agent` | `cliVersion` | `streamEventKey`.

`status` ∈ `new` | `acknowledged` | `wontDo`.

Module API (called from `handle_system` and the dispatcher's per-event hook):

```rust
pub fn load_snapshot(app: &AppHandle) -> FeatureSnapshot
pub fn save_snapshot(app: &AppHandle, snap: &FeatureSnapshot) -> Result<(), String>
pub fn load_gaps(app: &AppHandle) -> FeatureGaps
pub fn save_gaps(app: &AppHandle, gaps: &FeatureGaps) -> Result<(), String>

// Diff an incoming init payload against the current snapshot.
// Returns (new gaps to append, updated snapshot to persist).
pub fn diff_init_payload(snapshot: &FeatureSnapshot, init_data: &Value) -> (Vec<Gap>, FeatureSnapshot)

// Record a stream event key (idempotent — no-op if already seen).
// Returns Some(Gap) on first sight, None otherwise.
pub fn record_event_key(snapshot: &mut FeatureSnapshot, key: &str) -> Option<Gap>
```

### Rust: wiring

- [dispatch.rs](../src-tauri/src/dispatch.rs) — after computing `key.as_string()`, call `drift::record_event_key(...)`. New keys → push to gaps file + emit `sdk:feature_gap_added`. Snapshot kept in a `Mutex<FeatureSnapshot>` (Tauri-managed state) to avoid file I/O on every line.
- [lib.rs](../src-tauri/src/lib.rs) `handle_system` (or the new dispatcher's equivalent) — when `subtype == "init"`, call `drift::diff_init_payload(...)`. New gaps → append + emit. Updated snapshot → save.
- New Tauri commands:
  - `glyph_list_feature_gaps()` — returns the full `FeatureGaps` blob
  - `glyph_set_gap_status(gap_id, status)` — patches one entry's status
  - `glyph_dismiss_all_gaps()` — flips every `new` to `acknowledged`

### Rust: snapshot bootstrap

First-run: snapshot file doesn't exist. We don't want the very first `system/init` to surface every existing tool as a "gap" (that'd flood the user with 40+ gaps that are actually pre-existing). So:

- If `feature-snapshot.json` doesn't exist on a session's init, **seed it from the init payload without emitting gaps**. Subsequent inits diff normally.
- Log `[drift snapshot] bootstrap` so the seeding step is visible.

### React: gap surface

- New event listener `sdk:feature_gap_added` in the same useEffect as `sdk:unknown_event`. Appends to a top-level `featureGaps` state.
- On app load: invoke `glyph_list_feature_gaps()` to hydrate state from disk.
- **Top-bar pill** — placed next to the settings/theme buttons. Visible only when `featureGaps.some(g => g.status === 'new')` AND `glyphSettings.harness?.drift?.banner !== false`. Label = most recent new gap's name + kind icon (`tool` / `command` / etc.). Click opens Settings → Claude Coverage.
- **"מה חדש ב-Claude" subsection** under the existing Claude Coverage Settings category. Lists all gaps grouped by `kind`, each row with status dropdown (`new` / `acknowledged` / `wont-do`) and a "dismiss all new" button at the top.

### Settings keys (Phase 4 additions to `harness`)

| Key | Default | UI label (he / en) |
|---|---|---|
| `harness.drift.enabled` | `true` | זיהוי פיצ׳רים חדשים / Detect new Claude features |
| `harness.drift.banner` | `true` | הצג פס עליון כשיש חדש / Show top-bar pill on new gaps |

`drift.changelogFetch` (master plan) deferred.

`drift.enabled` master switch: when `false`, the diff is skipped entirely (no file writes, no events). For users who don't want any drift behavior at all.

---

## Phase-by-phase

### Step 1 — Drift module + snapshot files (~1h)

1. Create [src-tauri/src/drift.rs](../src-tauri/src/drift.rs) with serde structs + load/save/diff functions.
2. Add `mod drift;` to lib.rs.
3. Unit tests:
   - First-load seeds snapshot, returns zero gaps.
   - Second-load with same payload returns zero gaps.
   - Second-load with one new tool returns one `tool`-kind gap.
   - `record_event_key` is idempotent.

**Exit:** `cargo test --lib drift::` green.

### Step 2 — Wire into dispatcher + init handler (~30 min)

1. `dispatch.rs::handle_system` — when `subtype=="init"`, run diff, persist, emit `sdk:feature_gap_added` per new gap.
2. `dispatch::dispatch_stream_event` — call `record_event_key` after the dispatch decision. New key → persist + emit.
3. `[drift diff]` + `[drift snapshot]` logs.
4. Gate the whole thing on `harness.drift.enabled` (read at session start, same pattern as `useNewPipeline`).

**Exit:** Start a session, look at logs. First run: `[drift snapshot] bootstrap`. Subsequent: no gaps emitted unless something changes.

### Step 3 — Tauri commands + invoke handlers (~30 min)

1. `glyph_list_feature_gaps`, `glyph_set_gap_status`, `glyph_dismiss_all_gaps`.
2. Register in `tauri::generate_handler!` block.

**Exit:** Frontend can `invoke('glyph_list_feature_gaps')` and get a typed response.

### Step 4 — Frontend gap state + listener (~30 min)

1. Top-level `featureGaps` state in App.
2. Subscribe to `sdk:feature_gap_added` — append to state.
3. On mount: hydrate from `glyph_list_feature_gaps()`.
4. Settings: extend `harness` block with `drift?.enabled`, `drift?.banner` (defaults true).

**Exit:** `console.info('[drift gaps] hydrated', { count })` on load.

### Step 5 — Top-bar named pill (~45 min)

1. Pill component sitting in the top bar.
2. Visible when `featureGaps.some(g => g.status === 'new')` AND `drift.banner !== false`.
3. Label = most recent new gap's name (with kind icon).
4. Click → opens Settings with `initialCategory='claudeCoverage'`.
5. Hebrew + English labels.

**Exit:** Force-inject a gap (via a debug button or by mutating snapshot on disk and restarting), pill appears.

### Step 6 — Settings drift view (~45 min)

1. Extend `ClaudeCoverageSection` in [SettingsView.tsx](../src/SettingsView.tsx):
   - New row: `drift.enabled` toggle
   - New row: `drift.banner` toggle
   - "מה חדש ב-Claude" subsection grouping gaps by `kind`
   - Per-gap row: status dropdown (3 options) + dismiss
   - "Dismiss all new" button at the top
2. i18n strings for the new copy.

**Exit:** Open Settings → Claude Coverage. The pre-seeded gap (from Step 5) renders. Change its status, refresh, status persists.

### Step 7 — Manual validation (~30 min)

1. Restart Glyph. Confirm `[drift snapshot] bootstrap` appears on first session of a fresh install (delete the snapshot file to simulate).
2. Hack the snapshot to drop one tool, then start a session. The dropped tool should now appear as a new `tool` gap. Pill should show its name.
3. Mark it `acknowledged`. Restart. Verify the pill disappears (no `new` gaps) but the gap is still in the list with `acknowledged` status.
4. Mark it `wontDo`. Restart. Same as above; future sightings of the same name don't re-emit.

**Exit:** All four flows pass.

---

## Risks / honest tradeoffs

- **Cold-start UX**: the first time a user runs Phase 4 they'll seed silently — they won't see any gaps even though their Glyph is "ten tools behind." Tradeoff: avoiding a 40-item flood on first install. Alternative: on first seed, emit a single "Glyph is now tracking what Claude ships" notice. **Recommend** the silent seed — the pill is for *new* events, not pre-existing state.
- **Snapshot drift between Glyph installs**: if the same user runs Glyph on two machines, each maintains its own snapshot. They'll get notified about the same gap twice. Acceptable for v0.1 (Glyph is single-user, single-machine in practice).
- **Stream-event-key noise**: `system/task_started` and `system/task_progress` we saw in your last log will both surface as gaps the first time they happen on a fresh install. They're real gaps (Glyph doesn't render them), but they'll add ~5 entries to the initial post-seed list. That's the point of the detector, but be aware.
- **Snapshot corruption recovery**: if `feature-snapshot.json` becomes unparseable, the load path returns an empty snapshot — which would surface every existing tool as a "new" gap on the next init. **Mitigation**: on parse failure, log + treat as cold-start (bootstrap), DON'T diff against empty.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Persist gaps as JSONL (master plan suggestion) | A single JSON array is simpler to update (rewrite-on-status-change) and the list will never exceed a few dozen entries. JSONL was overkill. |
| Show pill counter ("3 new") | Master plan's Outsider call: number is meaningless. Name is actionable. |
| Auto-fetch changelog on every Glyph launch | Fragile (HTML shape, rate limits, network reachability). `system/init` is authoritative and always available. |
| Per-account snapshot | Multi-account drift is a rare problem; one snapshot per install is simpler. |
| Show notes textarea per gap | Adds clutter for v0.1's small list. Easy to add later if the list grows. |

## Open questions

- Should the pill auto-hide after N seconds even with `new` gaps still present? (Default: no — it sits there until dismissed. The user controls visibility via the toggle.)
- Should stream-event-key gaps be merged with same-event-key from a previous session? (Default: yes — `streamEventKeys` is a set, identical keys don't duplicate.)
- Should we add a "view raw payload" affordance per gap? (Defer — the gap struct already includes `name`; raw payload would balloon the file.)

## Security (rule 13)

- No new network calls in Phase 4 v0.1.
- File writes confined to app-local-data. No path traversal, no shell-out.
- Payload size cap: each gap entry is constrained to `{id, detectedAtMs, kind, name, status}` — no raw payload stored. The Phase 3 `sdk:unknown_event` already truncates to 8 KiB; gaps reference the key, not the body.

## Observability (rule 14)

**Rust:**
- `[drift snapshot] bootstrap` — first time we seed
- `[drift snapshot] save bytes=…` — every persist
- `[drift diff] new_gaps=…` — every init diff with gap count
- `[drift gaps] add kind=… name=…` — per new gap
- `[drift event_key] first_sight key=…` — per never-seen-before event key

**React:**
- `[drift gaps] hydrated count=…` — on app load
- `[drift gaps] add kind=… name=…` — on `sdk:feature_gap_added`
- `[drift pill] show name=…` / `[drift pill] hide` — pill visibility transitions
- `[drift settings] set_status gap_id=… status=…` — on every status change

## Settings (rule 15)

Adds two keys to the existing `harness` block:

| Key | Default | Note |
|---|---|---|
| `harness.drift.enabled` | `true` | Master switch. Off = no diff, no events, no pill. |
| `harness.drift.banner` | `true` | Pill visibility. Off = list still populates, pill hidden. |

Both surface in Settings → Claude Coverage. Bilingual labels per existing pattern.

---

## What ships at end of Phase 4

✅ Snapshot store under app-local-data
✅ Diff on every `system/init` against snapshot
✅ Stream-event-key first-sight detection
✅ `feature-gaps.json` with `new` / `acknowledged` / `wontDo` status per gap
✅ `glyph_list_feature_gaps` + `glyph_set_gap_status` + `glyph_dismiss_all_gaps` invokes
✅ React `featureGaps` state + `sdk:feature_gap_added` listener
✅ Top-bar named pill (visible only when `new` gaps exist + banner enabled)
✅ Settings → "מה חדש ב-Claude" view with status dropdowns + dismiss
✅ Two new settings keys (`drift.enabled`, `drift.banner`)
✅ Observability logs at every branch

## Deferred to a later phase

- Manual changelog WebFetch (`drift.changelogFetch` key reserved but unused)
- "Open docs" deep link per gap
- Free-text notes per gap
- Version-mismatch startup warning (Phase 5)
- Per-account snapshots
- Raw-payload disclosure per gap entry
