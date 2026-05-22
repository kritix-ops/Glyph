// Feature-drift detector.
//
// Phase 4 of _plans/2026-05-20-claude-harness-coverage-infrastructure.md
// (focused plan: _plans/2026-05-20-phase4-drift-detector.md).
//
// What this module does: compare every `system/init` payload (and every
// dispatched stream-json event key) against a persisted snapshot. New
// items become Gaps that get persisted to a sibling file with a status
// the user can toggle. The frontend renders the gap list under
// Settings → Claude Coverage → "מה חדש ב-Claude" and a top-bar pill
// names the most recent `new` gap so the user is nudged toward it.
//
// Why two files instead of one: the snapshot is "the last-seen state of
// the world" — overwritten on every diff. The gaps file is the user's
// "decision log" — append-only by detection, but per-entry status the
// user can toggle. Mixing them would mean either re-deriving status from
// the snapshot (impossible — snapshots don't carry decisions) or
// re-deriving gaps from the snapshot history (would require keeping
// every old snapshot). Two files is the lesser evil.
//
// Why JSON arrays not JSONL (master plan): the gap list will never
// exceed ~hundreds. A simple `serde_json::from_str::<FeatureGaps>(s)` is
// faster to maintain than a streaming line-reader, and the rewrite-on-
// status-change pattern is the same either way (the user toggles state,
// we re-serialize the whole list).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;

// Module-private mutex that serializes the read-modify-write of
// feature-gaps.json. Without it, two threads firing append_and_emit
// concurrently (e.g. drift detection on two open Glyph windows
// simultaneously, or two rapid-fire event_key first-sights inside one
// session) can each load the file, append, and save — the second save
// overwriting the first's gap. Static + OnceLock so init is lazy and
// there's exactly one instance per process. We intentionally use
// std::sync::Mutex rather than tokio::sync::Mutex: the critical
// section is purely synchronous file I/O, no .await points inside.
fn gaps_file_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

// Bumped on any incompatible change to the on-disk shape. Failed parses
// fall back to bootstrap mode (seed from current init), never to "treat
// everything as new" — see load_snapshot_or_bootstrap.
const SNAPSHOT_SCHEMA_VERSION: u32 = 1;
// v2 (2026-05-22): added auto-acknowledge migration in load_gaps. Older
// gaps files contain `New` rows for items that have always been
// rendered (Bash, assistant text, result/success, system/init).
// _plans/2026-05-22-claude-coverage-full-handling.md §2.4 flips those
// rows to `Acknowledged` and re-saves at v2 the first time we read a
// v1 file — the user's explicit decisions (WontDo) are preserved.
const GAPS_SCHEMA_VERSION: u32 = 2;

// ─── Known-handled registry ────────────────────────────────────────────
//
// _plans/2026-05-22-claude-coverage-full-handling.md §2.4: items in
// these two lists have a working renderer or a working
// dispatcher-side handler. Surfacing them as "New" in the Coverage
// panel misleads the user into thinking they're broken (this is the
// regression that prompted the plan). Both `record_event_key` and the
// init-diff loop check these predicates and skip Gap creation when a
// match fires. `load_gaps` runs the same predicate against existing
// rows on first read, flipping `New` to `Acknowledged` so the panel
// becomes a real inbox of *unhandled* events.
//
// Keep this list in sync with `harness::classify` and the React tool
// renderer registry. The cost of forgetting is one false-alarm gap;
// the cost of including too much is hiding a real regression. Prefer
// erring on the side of inclusion only when a dedicated renderer
// exists.

const KNOWN_HANDLED_TOOLS: &[&str] = &[
    // Built-in CLI tools — generic command pill renderer at
    // App.tsx tool dispatch covers all of these.
    "Bash",
    "Read",
    "Write",
    "Edit",
    "Glob",
    "Grep",
    "WebFetch",
    "WebSearch",
    "PowerShell",
    "NotebookEdit",
    // Harness tools with dedicated cards.
    "AskUserQuestion",
    "ExitPlanMode",
    "TodoWrite",
    // Task family — aggregator panel is the canonical UI.
    "Task",
    "TaskCreate",
    "TaskOutput",
    "TaskStop",
    // Skill bridge.
    "Skill",
    // Plan-mode session control.
    "EnterPlanMode",
];

const KNOWN_HANDLED_EVENT_KEYS: &[&str] = &[
    // Already rendered as chat bubbles / cost pills.
    "assistant/-/text/-",
    "assistant/-/thinking/-",
    "result/success/-/-",
    "result/error/-/-",
    "system/init/-/-",
    "user/-/-/-",
    // Renderer ships in _plans/2026-05-22 §2.3 (RateLimitBanner).
    // Listed here so the gap stops surfacing once the listener lands.
    "rate_limit_event/-/-/-",
];

// MCP-auth tools follow a pattern (`mcp__<server>__authenticate` /
// `mcp__<server>__complete_authentication`). _plans/2026-05-22 §2.1
// adds a generic renderer that handles every server matching this
// pattern, so the pattern check covers future MCP servers too. Other
// `mcp__*` tools (non-auth) still surface as gaps until a renderer
// catches up.
fn is_handled_tool(name: &str) -> bool {
    if KNOWN_HANDLED_TOOLS.contains(&name) {
        return true;
    }
    if let Some(rest) = name.strip_prefix("mcp__") {
        return rest.ends_with("__authenticate") || rest.ends_with("__complete_authentication");
    }
    false
}

fn is_handled_event_key(key: &str) -> bool {
    KNOWN_HANDLED_EVENT_KEYS.contains(&key)
}

// The on-disk snapshot of "what claude advertised last time we saw a
// system/init payload, plus every event key we've observed." BTreeSet
// gives stable ordering for the JSON (deterministic file content makes
// diffs in a text editor readable).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeatureSnapshot {
    pub schema_version: u32,
    pub last_updated_ms: u64,
    pub claude_cli_version: Option<String>,
    pub tools: BTreeSet<String>,
    pub slash_commands: BTreeSet<String>,
    pub skills: BTreeSet<String>,
    pub plugins: BTreeSet<String>,
    pub mcp_servers: BTreeSet<String>,
    pub agents: BTreeSet<String>,
    pub stream_event_keys: BTreeSet<String>,
}

impl Default for FeatureSnapshot {
    fn default() -> Self {
        FeatureSnapshot {
            schema_version: SNAPSHOT_SCHEMA_VERSION,
            last_updated_ms: 0,
            claude_cli_version: None,
            tools: BTreeSet::new(),
            slash_commands: BTreeSet::new(),
            skills: BTreeSet::new(),
            plugins: BTreeSet::new(),
            mcp_servers: BTreeSet::new(),
            agents: BTreeSet::new(),
            stream_event_keys: BTreeSet::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GapKind {
    Tool,
    SlashCommand,
    Skill,
    Plugin,
    McpServer,
    Agent,
    CliVersion,
    StreamEventKey,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GapStatus {
    /// Just detected. Counts toward the top-bar pill.
    New,
    /// User saw it, isn't acting on it yet, but doesn't want to be nudged.
    Acknowledged,
    /// User decided to permanently ignore. Future identical sightings
    /// do NOT re-emit (the snapshot already knows about the name).
    WontDo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub id: String,
    pub detected_at_ms: u64,
    pub kind: GapKind,
    pub name: String,
    pub status: GapStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureGaps {
    pub schema_version: u32,
    pub gaps: Vec<Gap>,
}

impl Default for FeatureGaps {
    fn default() -> Self {
        FeatureGaps {
            schema_version: GAPS_SCHEMA_VERSION,
            gaps: Vec::new(),
        }
    }
}

// Resolve the `<app-local-data>/glyph/<file>` path, creating the
// containing dir if needed. We deliberately use a `glyph` subdir so the
// drift files don't pollute the same directory as glyph-settings.json
// (settings is one file; drift is multi-file growing).
fn glyph_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app local data dir: {}", e))?;
    dir.push("glyph");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir glyph dir failed: {}", e))?;
    Ok(dir)
}

fn snapshot_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = glyph_dir(app)?;
    p.push("feature-snapshot.json");
    Ok(p)
}

fn gaps_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut p = glyph_dir(app)?;
    p.push("feature-gaps.json");
    Ok(p)
}

// Load the snapshot, or return None when the file doesn't exist yet
// (cold-start) so the caller can seed without diffing. Parse failures
// also return None — preventing "every existing tool re-surfaces as a
// new gap" if the file gets corrupted.
pub fn load_snapshot(app: &AppHandle) -> Option<FeatureSnapshot> {
    let path = snapshot_path(app).ok()?;
    if !path.exists() {
        return None;
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            log::warn!("[drift snapshot] read failed: {}", e);
            return None;
        }
    };
    match serde_json::from_str::<FeatureSnapshot>(&content) {
        Ok(s) if s.schema_version == SNAPSHOT_SCHEMA_VERSION => Some(s),
        Ok(s) => {
            log::warn!(
                "[drift snapshot] schema mismatch on disk={} current={} — treating as cold-start",
                s.schema_version,
                SNAPSHOT_SCHEMA_VERSION
            );
            None
        }
        Err(e) => {
            log::warn!(
                "[drift snapshot] parse failed ({}); treating as cold-start to avoid spurious gaps",
                e
            );
            None
        }
    }
}

pub fn save_snapshot(app: &AppHandle, snap: &FeatureSnapshot) -> Result<(), String> {
    let path = snapshot_path(app)?;
    let bytes = serde_json::to_vec_pretty(snap)
        .map_err(|e| format!("snapshot serialize failed: {}", e))?;
    std::fs::write(&path, &bytes).map_err(|e| format!("snapshot write failed: {}", e))?;
    log::info!(
        "[drift snapshot] save bytes={} path={}",
        bytes.len(),
        path.display()
    );
    Ok(())
}

pub fn load_gaps(app: &AppHandle) -> FeatureGaps {
    let path = match gaps_path(app) {
        Ok(p) => p,
        Err(_) => return FeatureGaps::default(),
    };
    if !path.exists() {
        return FeatureGaps::default();
    }
    let content = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(_) => return FeatureGaps::default(),
    };
    let mut gaps = serde_json::from_str::<FeatureGaps>(&content).unwrap_or_else(|e| {
        log::warn!("[drift gaps] parse failed: {} — starting with empty list", e);
        FeatureGaps::default()
    });

    // _plans/2026-05-22 §2.4 migration: a v1 file may contain `New` rows
    // for items that have always had a renderer (Bash, assistant text,
    // result/success, etc). Flip those to `Acknowledged` so the panel
    // matches the new semantics, then bump the schema so the migration
    // runs exactly once. Explicit `WontDo` choices are preserved.
    if gaps.schema_version < 2 {
        let mut flipped = 0u32;
        for g in gaps.gaps.iter_mut() {
            if g.status != GapStatus::New {
                continue;
            }
            let handled = match g.kind {
                GapKind::Tool => is_handled_tool(&g.name),
                GapKind::StreamEventKey => is_handled_event_key(&g.name),
                _ => false,
            };
            if handled {
                g.status = GapStatus::Acknowledged;
                flipped += 1;
            }
        }
        gaps.schema_version = GAPS_SCHEMA_VERSION;
        log::info!(
            "[drift migration] gaps v1->v2 flipped={} total={}",
            flipped,
            gaps.gaps.len()
        );
        if let Err(e) = save_gaps(app, &gaps) {
            log::warn!("[drift migration] save failed: {}", e);
        }
    }
    gaps
}

pub fn save_gaps(app: &AppHandle, gaps: &FeatureGaps) -> Result<(), String> {
    let path = gaps_path(app)?;
    let bytes =
        serde_json::to_vec_pretty(gaps).map_err(|e| format!("gaps serialize failed: {}", e))?;
    std::fs::write(&path, &bytes).map_err(|e| format!("gaps write failed: {}", e))?;
    log::info!("[drift gaps] save bytes={} count={}", bytes.len(), gaps.gaps.len());
    Ok(())
}

// Pull a [string-or-object] array out of an init payload, extracting a
// `name`-like key from each entry. Returns the set sorted by BTreeSet
// for determinism.
fn extract_names(value: Option<&Value>) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return out;
    };
    for entry in arr {
        if let Some(s) = entry.as_str() {
            out.insert(s.to_string());
        } else if let Some(name) = entry.get("name").and_then(|v| v.as_str()) {
            out.insert(name.to_string());
        }
    }
    out
}

// Helper: epoch milliseconds. Centralized so the snapshot and gap rows
// share one clock source.
fn now_ms() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Helper: simple UUID-ish gap ID. We don't depend on the uuid crate for
// the drift module specifically; epoch nanos + kind discriminant is
// collision-resistant enough for a per-machine append-only list.
fn make_gap_id(kind: GapKind, name: &str) -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!(
        "{}-{}-{}",
        match kind {
            GapKind::Tool => "tool",
            GapKind::SlashCommand => "slash",
            GapKind::Skill => "skill",
            GapKind::Plugin => "plugin",
            GapKind::McpServer => "mcp",
            GapKind::Agent => "agent",
            GapKind::CliVersion => "cli",
            GapKind::StreamEventKey => "evt",
        },
        nanos,
        // Best-effort name fragment for diagnostic readability.
        name.chars()
            .take(16)
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect::<String>()
    )
}

// Build a snapshot from the raw init data field. The init payload's
// `data` blob shape was captured in
// _plans/2026-05-20-stream-json-observed-contract.md.
pub fn snapshot_from_init(init_data: &Value) -> FeatureSnapshot {
    FeatureSnapshot {
        schema_version: SNAPSHOT_SCHEMA_VERSION,
        last_updated_ms: now_ms(),
        claude_cli_version: init_data
            .get("claude_code_version")
            .and_then(|v| v.as_str())
            .map(String::from),
        tools: extract_names(init_data.get("tools")),
        slash_commands: extract_names(init_data.get("slash_commands")),
        skills: extract_names(init_data.get("skills")),
        plugins: extract_names(init_data.get("plugins")),
        mcp_servers: extract_names(init_data.get("mcp_servers")),
        agents: extract_names(init_data.get("agents")),
        stream_event_keys: BTreeSet::new(),
    }
}

// The diff itself. Returns (new gaps to append, updated snapshot to
// persist). The updated snapshot folds in the new init *and* preserves
// the existing `stream_event_keys` set (which is event-driven, not
// init-driven).
pub fn diff_init_payload(
    snapshot: &FeatureSnapshot,
    init_data: &Value,
) -> (Vec<Gap>, FeatureSnapshot) {
    let incoming = snapshot_from_init(init_data);
    let mut new_gaps: Vec<Gap> = Vec::new();
    let now = now_ms();

    let mut push = |kind: GapKind, name: &str| {
        new_gaps.push(Gap {
            id: make_gap_id(kind, name),
            detected_at_ms: now,
            kind,
            name: name.to_string(),
            status: GapStatus::New,
        });
    };

    for name in incoming.tools.difference(&snapshot.tools) {
        // _plans/2026-05-22 §2.4: built-in tools and MCP-auth tools have
        // dedicated renderers — they should not appear as gaps.
        if is_handled_tool(name) {
            log::info!("[drift handled-skip] kind=tool name={}", name);
            continue;
        }
        push(GapKind::Tool, name);
    }
    for name in incoming.slash_commands.difference(&snapshot.slash_commands) {
        push(GapKind::SlashCommand, name);
    }
    for name in incoming.skills.difference(&snapshot.skills) {
        push(GapKind::Skill, name);
    }
    for name in incoming.plugins.difference(&snapshot.plugins) {
        push(GapKind::Plugin, name);
    }
    for name in incoming.mcp_servers.difference(&snapshot.mcp_servers) {
        push(GapKind::McpServer, name);
    }
    for name in incoming.agents.difference(&snapshot.agents) {
        push(GapKind::Agent, name);
    }
    if incoming.claude_cli_version != snapshot.claude_cli_version {
        if let Some(v) = incoming.claude_cli_version.as_deref() {
            // Only emit on actual change (not on first sight where the
            // old value is None — diff_init_payload is called from the
            // "warm" path; cold-start uses snapshot_from_init directly
            // without diffing).
            if snapshot.claude_cli_version.is_some() {
                push(GapKind::CliVersion, v);
            }
        }
    }

    // The merged snapshot we'll persist: incoming names, but carry
    // forward the event-key set (init doesn't tell us about events).
    let mut merged = incoming;
    merged.stream_event_keys = snapshot.stream_event_keys.clone();
    (new_gaps, merged)
}

// Record a stream-event key (called from dispatch.rs per line). Returns
// Some(Gap) the first time the key is observed, None on every repeat
// hit (which is most of them — the same set of keys recurs constantly).
// Mutates the snapshot in place; caller persists after batching.
pub fn record_event_key(snapshot: &mut FeatureSnapshot, key: &str) -> Option<Gap> {
    if !snapshot.stream_event_keys.insert(key.to_string()) {
        return None;
    }
    snapshot.last_updated_ms = now_ms();
    // _plans/2026-05-22 §2.4: still record into the snapshot so we don't
    // re-fire the predicate on every line, but swallow the Gap so it
    // never reaches the Coverage panel. The snapshot grows by one set
    // entry either way; the user-visible inbox stays clean.
    if is_handled_event_key(key) {
        log::info!("[drift handled-skip] kind=event_key key={}", key);
        return None;
    }
    Some(Gap {
        id: make_gap_id(GapKind::StreamEventKey, key),
        detected_at_ms: snapshot.last_updated_ms,
        kind: GapKind::StreamEventKey,
        name: key.to_string(),
        status: GapStatus::New,
    })
}

// ─── Runtime state + observation helpers ────────────────────────────────
//
// Tauri-managed handle so the dispatcher can update the snapshot from
// inside the stdout loop without paying a load_snapshot cost per line.
// The snapshot lazy-loads from disk on first use (ensure_loaded), and
// persists on every write — but writes only happen on first-sighting
// of a name or event key, which is bounded by the size of claude's
// tool/command/skill inventory. Sustained per-line cost is one lock
// acquire + one BTreeSet contains check.

#[derive(Default, Clone)]
pub struct DriftStateHandle(pub Arc<Mutex<DriftState>>);

#[derive(Default)]
pub struct DriftState {
    pub snapshot: FeatureSnapshot,
    /// True once `ensure_loaded` has tried (success or not) to read the
    /// on-disk snapshot. Guards against re-reading every call.
    pub loaded: bool,
    /// True when the snapshot was successfully loaded from a real file
    /// (not the default empty struct). False on cold-start; the next
    /// system/init seeds and flips this true, intentionally suppressing
    /// the diff so we don't surface every pre-existing tool as a "new"
    /// gap on fresh installs.
    pub bootstrapped: bool,
}

// Lazy-load the on-disk snapshot into the in-memory state. Uses the
// classic double-check locking pattern so the actual file read happens
// OUTSIDE the DriftState mutex:
//
//   1. Acquire the lock briefly; bail if already loaded.
//   2. Release the lock, do the file read (sync I/O — KB scale).
//   3. Re-acquire the lock; double-check the loaded flag (another
//      thread might have raced ahead while we were reading), then
//      install the loaded snapshot.
//
// Why bother: rule 14 + the agent review flagged "Mutex hold spans
// file I/O" as architecturally fragile. Even though the read is
// synchronous and fast in practice, this refactor lets the snapshot
// mutex protect *state*, not *I/O*, which makes any future move to
// tokio::fs / async-only safe by construction. The redundant-file-read
// race in step 2 is acceptable (two threads can race a fresh-install
// cold-start; both read the same empty/missing file and produce the
// same default state, so the loser's write is harmless).
fn ensure_loaded(app: &AppHandle, handle: &DriftStateHandle) {
    // Step 1: fast path — already loaded.
    if handle.0.lock().unwrap().loaded {
        return;
    }
    // Step 2: read off-lock.
    let snapshot_opt = load_snapshot(app);
    // Step 3: re-acquire + double-check.
    let mut state = handle.0.lock().unwrap();
    if state.loaded {
        return;
    }
    match snapshot_opt {
        Some(s) => {
            log::info!(
                "[drift snapshot] loaded tools={} commands={} skills={} plugins={} mcp={} agents={} event_keys={}",
                s.tools.len(),
                s.slash_commands.len(),
                s.skills.len(),
                s.plugins.len(),
                s.mcp_servers.len(),
                s.agents.len(),
                s.stream_event_keys.len()
            );
            state.snapshot = s;
            state.bootstrapped = true;
        }
        None => {
            log::info!("[drift snapshot] cold-start (no file on disk)");
            state.bootstrapped = false;
        }
    }
    state.loaded = true;
}

// Invalidate the in-memory cache so the next observe_* call re-reads
// the snapshot file from disk. Called at session-spawn time so external
// edits to feature-snapshot.json (e.g. manually removing a tool to test
// the drift detector) take effect on the next session without needing
// a full Glyph restart. Cost: one file read per session start, which
// is negligible — the snapshot is a few KB at most.
pub fn invalidate_cache(state_handle: &DriftStateHandle) {
    let mut state = state_handle.0.lock().unwrap();
    if state.loaded {
        log::info!("[drift snapshot] cache invalidated for fresh session");
        state.loaded = false;
        // Keep `bootstrapped`/`snapshot` untouched — ensure_loaded will
        // overwrite them when the file is re-read. Resetting now would
        // briefly expose a default-empty snapshot to any racing reader.
    }
}

// Frontend payload for a newly-detected gap. Mirrors the Gap struct
// 1:1; carries session_uid so the React side can route to the right
// tab if multi-session drift ever surfaces.
#[derive(Serialize, Clone)]
pub struct FeatureGapAddedPayload {
    pub session_uid: String,
    pub gap: Gap,
}

// Append a gap to the on-disk gaps blob and emit a Tauri event. Common
// tail used by both observe_init and observe_event_key.
//
// The read-modify-write block (load → push → save) is protected by a
// module-private mutex (`gaps_file_lock`) so concurrent callers from
// different sessions / event types don't clobber each other's appends.
// Without the lock: T1 reads, T2 reads, T1 saves, T2 saves overwriting
// T1's new entry. The emit happens AFTER the lock drops so frontend
// listeners aren't blocked on file I/O.
fn append_and_emit(app: &AppHandle, session_uid: &str, gap: &Gap) {
    {
        let _guard = gaps_file_lock()
            .lock()
            .unwrap_or_else(|poisoned| {
                log::warn!(
                    "[drift gaps] file lock was poisoned; recovering: {}",
                    poisoned
                );
                poisoned.into_inner()
            });
        let mut gaps_blob = load_gaps(app);
        gaps_blob.gaps.push(gap.clone());
        log::info!(
            "[drift gaps] add kind={:?} name={} status={:?}",
            gap.kind,
            gap.name,
            gap.status
        );
        if let Err(e) = save_gaps(app, &gaps_blob) {
            log::warn!("[drift gaps] save failed: {}", e);
        }
    } // _guard dropped here
    if let Err(e) = app.emit(
        "sdk:feature_gap_added",
        FeatureGapAddedPayload {
            session_uid: session_uid.to_string(),
            gap: gap.clone(),
        },
    ) {
        log::warn!("[drift gaps] emit failed: {}", e);
    }
}

// Called by the dispatcher when a system/init payload is observed. Two
// flows:
//   1. Cold-start (no snapshot on disk yet): seed silently, no gaps,
//      no diff. The next init compares against this baseline.
//   2. Warm: diff incoming against current snapshot, emit a Gap per
//      new tool/command/skill/plugin/mcp_server/agent, persist the
//      merged snapshot.
pub fn observe_init(
    app: &AppHandle,
    state_handle: &DriftStateHandle,
    session_uid: &str,
    init_data: &Value,
    enabled: bool,
) {
    if !enabled {
        return;
    }
    ensure_loaded(app, state_handle);
    let mut state = state_handle.0.lock().unwrap();

    if !state.bootstrapped {
        state.snapshot = snapshot_from_init(init_data);
        state.bootstrapped = true;
        log::info!(
            "[drift snapshot] bootstrap tools={} commands={} skills={} plugins={} mcp={} agents={}",
            state.snapshot.tools.len(),
            state.snapshot.slash_commands.len(),
            state.snapshot.skills.len(),
            state.snapshot.plugins.len(),
            state.snapshot.mcp_servers.len(),
            state.snapshot.agents.len()
        );
        let snap_clone = state.snapshot.clone();
        drop(state);
        if let Err(e) = save_snapshot(app, &snap_clone) {
            log::warn!("[drift snapshot] bootstrap save failed: {}", e);
        }
        return;
    }

    let (new_gaps, merged) = diff_init_payload(&state.snapshot, init_data);
    state.snapshot = merged;
    log::info!("[drift diff] new_gaps={}", new_gaps.len());
    let snap_clone = state.snapshot.clone();
    drop(state);
    if let Err(e) = save_snapshot(app, &snap_clone) {
        log::warn!("[drift snapshot] save failed: {}", e);
    }
    for gap in &new_gaps {
        append_and_emit(app, session_uid, gap);
    }
}

// ─── Tauri commands ─────────────────────────────────────────────────────
//
// Three commands surface the gap list to the React side. They all read
// from / write to feature-gaps.json directly (not via DriftStateHandle —
// the gap list is decoupled from the in-memory snapshot, persisted on
// every change). Settings UI uses these to render the "מה חדש ב-Claude"
// view + the dismiss-all button.

#[tauri::command]
pub async fn glyph_list_feature_gaps(
    app: tauri::AppHandle,
) -> Result<FeatureGaps, String> {
    Ok(load_gaps(&app))
}

#[tauri::command]
pub async fn glyph_set_gap_status(
    app: tauri::AppHandle,
    gap_id: String,
    status: GapStatus,
) -> Result<(), String> {
    // Same read-modify-write protection as append_and_emit. Without
    // this, a status change during a streaming session could race
    // with the dispatcher appending a new gap and the loser's edit
    // would silently vanish.
    let _guard = gaps_file_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut gaps = load_gaps(&app);
    let mut hit = false;
    for g in gaps.gaps.iter_mut() {
        if g.id == gap_id {
            log::info!(
                "[drift gaps] set_status id={} from={:?} to={:?}",
                gap_id,
                g.status,
                status
            );
            g.status = status;
            hit = true;
            break;
        }
    }
    if !hit {
        log::warn!("[drift gaps] set_status missed id={}", gap_id);
    }
    save_gaps(&app, &gaps)
}

#[tauri::command]
pub async fn glyph_dismiss_all_gaps(app: tauri::AppHandle) -> Result<u32, String> {
    let _guard = gaps_file_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut gaps = load_gaps(&app);
    let mut flipped = 0u32;
    for g in gaps.gaps.iter_mut() {
        if g.status == GapStatus::New {
            g.status = GapStatus::Acknowledged;
            flipped += 1;
        }
    }
    log::info!("[drift gaps] dismiss_all flipped={}", flipped);
    save_gaps(&app, &gaps)?;
    Ok(flipped)
}

// Called by the dispatcher after every stream-json line. First-sight
// keys flip into the snapshot's stream_event_keys set, persist, and
// emit a Gap. Subsequent sightings are no-ops (the BTreeSet::insert
// returns false, so we never even touch the disk).
pub fn observe_event_key(
    app: &AppHandle,
    state_handle: &DriftStateHandle,
    session_uid: &str,
    key: &str,
    enabled: bool,
) {
    if !enabled {
        return;
    }
    ensure_loaded(app, state_handle);
    let mut state = state_handle.0.lock().unwrap();
    // Suppress event-key gaps until the init snapshot has been seeded.
    // Otherwise the first session of a fresh install would emit a gap
    // per unique event key (system/init/-/-, assistant/-/text/-, etc.)
    // *before* the user even sees their first AskUserQuestion.
    if !state.bootstrapped {
        return;
    }
    let Some(gap) = record_event_key(&mut state.snapshot, key) else {
        return;
    };
    log::info!("[drift event_key] first_sight key={}", key);
    let snap_clone = state.snapshot.clone();
    drop(state);
    if let Err(e) = save_snapshot(app, &snap_clone) {
        log::warn!("[drift snapshot] save (event_key) failed: {}", e);
    }
    append_and_emit(app, session_uid, &gap);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_init() -> Value {
        json!({
            "claude_code_version": "2.1.142",
            "tools": ["Bash", "Read", "AskUserQuestion"],
            "slash_commands": ["/clear", "/init"],
            "skills": ["claude-code-guide"],
            "plugins": [{"name": "next-forge", "path": "/foo"}],
            "mcp_servers": [{"name": "context7", "status": "connected"}],
            "agents": ["Explore"]
        })
    }

    #[test]
    fn snapshot_from_init_captures_all_fields() {
        let snap = snapshot_from_init(&sample_init());
        assert_eq!(snap.claude_cli_version.as_deref(), Some("2.1.142"));
        assert!(snap.tools.contains("Bash"));
        assert!(snap.tools.contains("AskUserQuestion"));
        assert!(snap.slash_commands.contains("/clear"));
        assert!(snap.skills.contains("claude-code-guide"));
        assert!(snap.plugins.contains("next-forge"));
        assert!(snap.mcp_servers.contains("context7"));
        assert!(snap.agents.contains("Explore"));
        assert!(snap.stream_event_keys.is_empty());
    }

    #[test]
    fn diff_same_payload_returns_no_gaps() {
        let snap = snapshot_from_init(&sample_init());
        let (gaps, _) = diff_init_payload(&snap, &sample_init());
        assert!(gaps.is_empty(), "no gaps expected on identical payload");
    }

    #[test]
    fn diff_new_tool_creates_one_gap() {
        let snap = snapshot_from_init(&sample_init());
        let mut next = sample_init();
        let tools = next.get_mut("tools").unwrap().as_array_mut().unwrap();
        tools.push(Value::String("WebSearchExperimental".to_string()));
        let (gaps, _) = diff_init_payload(&snap, &next);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].kind, GapKind::Tool);
        assert_eq!(gaps[0].name, "WebSearchExperimental");
        assert_eq!(gaps[0].status, GapStatus::New);
    }

    #[test]
    fn diff_cli_version_change_creates_gap() {
        let snap = snapshot_from_init(&sample_init());
        let mut next = sample_init();
        next["claude_code_version"] = Value::String("2.2.0".to_string());
        let (gaps, _) = diff_init_payload(&snap, &next);
        assert_eq!(gaps.len(), 1);
        assert_eq!(gaps[0].kind, GapKind::CliVersion);
        assert_eq!(gaps[0].name, "2.2.0");
    }

    #[test]
    fn diff_cold_to_warm_does_not_emit_cli_version_gap() {
        // snapshot has no version (cold-start case never hit, but defensive)
        let mut snap = snapshot_from_init(&sample_init());
        snap.claude_cli_version = None;
        let (gaps, merged) = diff_init_payload(&snap, &sample_init());
        // Tools/etc identical → no tool gaps. CLI version was None on
        // old side so even though it differs, we don't emit (avoids
        // "every fresh install thinks the CLI just upgraded").
        let cli_gaps: Vec<&Gap> = gaps
            .iter()
            .filter(|g| g.kind == GapKind::CliVersion)
            .collect();
        assert!(
            cli_gaps.is_empty(),
            "no CLI gap when previous was None"
        );
        assert_eq!(merged.claude_cli_version.as_deref(), Some("2.1.142"));
    }

    #[test]
    fn diff_preserves_event_keys_across_merge() {
        let mut snap = snapshot_from_init(&sample_init());
        snap.stream_event_keys.insert("system/init/-/-".to_string());
        snap.stream_event_keys.insert("rate_limit_event/-/-/-".to_string());
        let (_, merged) = diff_init_payload(&snap, &sample_init());
        assert!(merged.stream_event_keys.contains("system/init/-/-"));
        assert!(merged.stream_event_keys.contains("rate_limit_event/-/-/-"));
    }

    #[test]
    fn record_event_key_first_sight_returns_gap() {
        let mut snap = FeatureSnapshot::default();
        let gap = record_event_key(&mut snap, "compact_boundary/-/-/-");
        assert!(gap.is_some());
        let gap = gap.unwrap();
        assert_eq!(gap.kind, GapKind::StreamEventKey);
        assert_eq!(gap.name, "compact_boundary/-/-/-");
        assert_eq!(gap.status, GapStatus::New);
        assert!(snap.stream_event_keys.contains("compact_boundary/-/-/-"));
    }

    #[test]
    fn record_event_key_second_sight_returns_none() {
        let mut snap = FeatureSnapshot::default();
        // Use compact_boundary (not in KNOWN_HANDLED_EVENT_KEYS) so the
        // first sight returns Some — see handled_event_key_test below
        // for the KNOWN_HANDLED case.
        let first = record_event_key(&mut snap, "compact_boundary/-/-/-");
        let second = record_event_key(&mut snap, "compact_boundary/-/-/-");
        assert!(first.is_some());
        assert!(second.is_none(), "second sight must be idempotent");
        assert_eq!(snap.stream_event_keys.len(), 1);
    }

    // _plans/2026-05-22-claude-coverage-full-handling.md §2.4 coverage:
    // handled tools / event keys must record into the snapshot (so we
    // don't re-fire on every line) but must NOT produce a Gap.

    #[test]
    fn record_event_key_handled_key_records_but_returns_none() {
        let mut snap = FeatureSnapshot::default();
        let gap = record_event_key(&mut snap, "rate_limit_event/-/-/-");
        assert!(gap.is_none(), "handled key should not emit gap");
        assert!(
            snap.stream_event_keys.contains("rate_limit_event/-/-/-"),
            "handled key still recorded so future sightings stay no-op"
        );
    }

    #[test]
    fn diff_skips_handled_tools() {
        // Snapshot is empty; the next init brings in a built-in tool
        // (Bash) and a genuinely-novel tool (FooBar). Only FooBar
        // should produce a gap.
        let snap = FeatureSnapshot::default();
        let next = json!({
            "tools": ["Bash", "FooBar"],
            "slash_commands": [],
            "skills": [],
            "plugins": [],
            "mcp_servers": [],
            "agents": [],
        });
        let (gaps, _) = diff_init_payload(&snap, &next);
        let tool_gaps: Vec<&Gap> = gaps.iter().filter(|g| g.kind == GapKind::Tool).collect();
        assert_eq!(tool_gaps.len(), 1, "Bash must be filtered out");
        assert_eq!(tool_gaps[0].name, "FooBar");
    }

    #[test]
    fn is_handled_tool_matches_mcp_auth_pattern() {
        assert!(is_handled_tool("Bash"));
        assert!(is_handled_tool("AskUserQuestion"));
        assert!(is_handled_tool("mcp__claude_ai_Gmail__authenticate"));
        assert!(is_handled_tool(
            "mcp__claude_ai_Google_Calendar__complete_authentication"
        ));
        assert!(!is_handled_tool("mcp__claude_ai_Gmail__send_email"));
        assert!(!is_handled_tool("SomeNewTool"));
    }

    #[test]
    fn extract_names_handles_string_and_object_arrays() {
        // string array
        let v = json!(["a", "b"]);
        let names = extract_names(Some(&v));
        assert!(names.contains("a"));
        assert!(names.contains("b"));
        // object-with-name array
        let v = json!([{ "name": "x" }, { "name": "y" }]);
        let names = extract_names(Some(&v));
        assert!(names.contains("x"));
        assert!(names.contains("y"));
        // object-without-name array (should silently skip)
        let v = json!([{ "id": "no-name-here" }]);
        let names = extract_names(Some(&v));
        assert!(names.is_empty());
    }
}
