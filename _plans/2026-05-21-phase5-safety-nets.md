# Phase 5 — Safety nets

**Date:** 2026-05-21
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Draft for Yoav approval. Phase 4 shipped yesterday; gap detector confirmed working on real claude.ai MCP integrations.

---

## Why now

Phases 1–4 shipped harness coverage end-to-end: AskUserQuestion / ExitPlanMode / TodoWrite cards, MCP permission bridge, L1 dispatcher with normalized event keys, drift detector with "What's new in Claude." What's left from the master plan are the *safety nets* — soft signals that catch breakage before it bites.

## Goals

1. **Version pinning + soft mismatch warning** — Glyph knows which claude CLI version it was tested against. When the installed binary doesn't match, the user sees a one-time-per-launch notice (and a row in Settings → Claude Coverage). Not a block, not a modal — a soft heads-up so a surprise breakage has a plausible explanation.
2. **Observability sweep** — audit every log namespace the master plan called for, fill in the gaps (drift banner show/hide, version-mismatch detection, post-turn watchdog firing) so a future bug report can be triaged from the log alone.
3. **QA pass** — walk through every shipped flow once with the new pipeline + drift on. Document anything weird.

## Non-goals (scoped down from the master plan)

- **No fixture replay regression suite.** The master plan calls for "20+ pinned transcripts replayed through old AND new pipelines." No fixtures exist on disk; building a capture+replay harness AND collecting 20 representative transcripts is its own day. Defer to a Phase 5b when the manual validation actually surfaces a regression worth catching.
- **No CI wiring.** Glyph has no CI (no GitHub Actions, no test runner in `package.json` beyond `tsc`). Wiring CI is its own decision — touching tauri-action, signing, badges, etc. Scope creep for this phase. Manual `cargo test --lib` + `npx tsc --noEmit` stay the contract for now.
- **No anomaly detection** beyond the version mismatch. Master plan's bigger blue-sky pieces (rate-limit anomalies, stuck-stream watchdogs, etc.) stay in v0.2+ roadmap.

---

## Architecture

### Version pinning (Rust)

- New `const GLYPH_TESTED_AGAINST_CLAUDE_VERSION: &str = "2.1.142"` in [src-tauri/src/harness.rs](../src-tauri/src/harness.rs). Pin updated by hand when Glyph is verified against a new claude version.
- New helper `harness::version_status(installed: &str) -> VersionStatus` returning `Match | Newer | Older | Unknown` based on simple semver comparison.
- The installed version is already in the startup log (`[glyph auth] startup preflight result=Ok { version: "2.1.142" }`). Phase 5 captures it into a Tauri-managed `ClaudeCliVersionInfo` state so the frontend can read it.

### Version mismatch surface

Two display points:

1. **One-time-per-launch notice** — first session of a fresh Glyph launch where:
   - `harness.versionMismatch.warn` is true (default), AND
   - `version_status` is `Newer` or `Older` or `Unknown`
   
   Notice text names both versions and points the user to Settings → Claude Coverage. Dismissable like any notice; doesn't re-show until next Glyph launch.

2. **Settings → Claude Coverage row** — always shown when the section is open:
   - Two values side by side: "Installed: 2.1.142" / "Tested against: 2.1.142"
   - Green check on match, amber warning on mismatch
   - Toggle to suppress the notice (`versionMismatch.warn`)

### Observability sweep

Audit checklist against the master plan's required logs:

| Namespace | Current state |
|---|---|
| `[stream dispatch]` | ✓ Phase 3 |
| `[stream stdin]` | ✓ pre-existing |
| `[drift snapshot]` / `[drift diff]` / `[drift gaps]` / `[drift event_key]` | ✓ Phase 4 |
| `[harness classify]` | ✓ Phase 3 |
| `[harness pipeline flag]` | ✓ Phase 3 |
| `[harness tool render]` / `[harness tool respond]` | ✓ Phase 1–3 |
| `[harness askUser watchdog *]` | ✓ added today |
| `[recovery action]` | ✓ StuckSessionCard already logs |
| `[drift banner]` (show/hide pill transitions) | ❌ missing — add in this phase |
| `[harness version]` (installed / pinned / status) | ❌ new — add in this phase |
| `[harness version mismatch_notice]` (fire / suppress) | ❌ new — add in this phase |

### Settings keys (Phase 5 additions)

| Key | Default | UI label (he / en) |
|---|---|---|
| `harness.versionMismatch.warn` | `true` | אזהרה על אי-תאימות גרסת Claude / Warn on Claude version mismatch |

---

## Phase-by-phase

### Step 1 — Version pinning + comparison (~45 min)

1. Add `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` const + `VersionStatus` enum + `version_status()` function in [src-tauri/src/harness.rs](../src-tauri/src/harness.rs).
2. Unit tests:
   - Identical → `Match`
   - Newer minor / patch → `Newer`
   - Older minor / patch → `Older`
   - Garbage string → `Unknown`
3. Add a `pub fn check_version_and_log(installed: &str)` that emits `[harness version] installed=… tested=… status=…`.

**Exit:** `cargo test --lib harness::version_` passes; log line appears at app boot.

### Step 2 — Capture installed version + expose to frontend (~30 min)

1. Add `ClaudeCliVersionInfo(Arc<Mutex<Option<String>>>)` Tauri-managed state.
2. At startup, populate it from the existing preflight result.
3. New invoke command `glyph_get_claude_version() -> Option<ClaudeVersionInfo>` returning `{installed, testedAgainst, status}`.
4. Frontend type + invoke on app mount, store in App state.

**Exit:** Frontend has `claudeVersionInfo: { installed, testedAgainst, status }` accessible by any child component.

### Step 3 — Settings row + mismatch warning toggle (~30 min)

1. Add `harness.versionMismatch?: { warn?: boolean }` to `GlyphSettings` + `HarnessSettingsShape`.
2. Extend `ClaudeCoverageSection` with a "Claude CLI version" row: installed vs tested-against, color-coded.
3. Add toggle for `warn`.
4. i18n strings for the new copy.

**Exit:** Settings → Claude Coverage shows version status + toggle. Mismatch case shows amber warning icon.

### Step 4 — One-time-per-launch notice (~30 min)

1. Top-level App ref `versionNoticeShownThisLaunch` defaults `false`.
2. When the first session of this launch ends its first turn (sdk:result), if `claudeVersionInfo.status !== 'match'` AND `harness.versionMismatch.warn !== false` AND `!versionNoticeShownThisLaunch`: push a notice in that session. Flip the flag.
3. Notice text: "Claude CLI is X.Y.Z; Glyph was last tested against A.B.C. Things may behave unexpectedly. Open Settings → Claude Coverage."
4. Log `[harness version mismatch_notice] fired session=…`.

**Exit:** Force a mismatch (hack the const), restart, send a message in any tab → notice appears in that session. Send another message in another tab → no second notice this launch.

### Step 5 — Drift banner show/hide log (~10 min)

Add `[drift banner] show name=…` / `[drift banner] hide` in the App-side derivation where `driftPill` is computed. Tiny chunk — observability sweep, not a behavior change.

**Exit:** Toggling `drift.banner` in Settings emits a hide log; appearance of a new gap emits show.

### Step 6 — QA pass + manual validation (~30 min)

Walk through with new pipeline + drift on:
1. **Plain prompt** — Bash + Read + Edit. Verify pill stays hidden if no new gaps; logs trace correctly.
2. **AskUserQuestion** — multi-tab flow, auto-advance + auto-submit, watchdog if model bails.
3. **ExitPlanMode** — accept default permission, see the next prompt run with that mode.
4. **TodoWrite** — checklist renders, transitions on status change.
5. **Drift detector** — remove a tool from snapshot (now that cache-invalidate fires per session), see gap surface + pill name it.
6. **Version mismatch** — hack the pinned const, restart, see the notice fire exactly once.
7. **Settings → Claude Coverage** — every toggle works, version row reads right, gap list status changes persist.

**Exit:** All seven walk-through steps pass. Anything weird gets logged here for follow-up.

---

## Risks / honest tradeoffs

- **Version comparison is naïve.** `semver` crate would handle pre-release suffixes, build metadata, etc. cleanly. For Glyph's needs (compare two `<major>.<minor>.<patch>` strings) a hand-written parse is enough and saves a dependency. If claude ever ships `2.2.0-rc.1` we revisit.
- **One-time-per-launch dismiss is in-memory only.** If the user dismisses on Monday and the same mismatch still exists Tuesday, they get warned again on Tuesday. That's intentional — the warning is per-launch, not per-version. Persisting "last seen mismatch" adds complexity for marginal value.
- **No fixture replay.** Manual validation in Step 6 is the substitute. If a regression slips, it bites a real user — but that's been the contract since Phase 1 and we haven't been bitten yet on harness flow.
- **No CI.** Same story. `cargo test` + `npx tsc --noEmit` are the local gates.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Modal at startup on mismatch | Master plan was firm: soft warning. Modal is too aggressive for a probabilistic risk. |
| Use the `semver` crate | One more dep for one line of code. Hand-written parse is fine for `X.Y.Z`. |
| Persist "dismissed mismatch" across launches | Marginal UX gain (you'd get warned again after upgrade either way). Per-launch is cleaner. |
| Wire CI in this phase | Decision space (signing, secrets, runners, badges, …) is its own multi-hour discussion. Park for a dedicated milestone. |

## Open questions

- Should the version mismatch surface in the top-bar pill (next to the drift pill) instead of just as a notice + Settings row? **Lean no** — the notice is louder and dismissable; pill would compete with the drift pill for attention.
- Should `Newer` (installed > tested) warn the same as `Older`? **Yes for v0.1** — both directions can break things. Users typically upgrade so `Newer` will be the common case; that's fine.

## Security (rule 13)

- No new network calls.
- No new file writes (settings already persists harness.*).
- Version string read from claude's `--version` stdout already happens at startup; we just capture it.

## Observability (rule 14)

New log points (Step 1, 2, 4, 5):
- `[harness version] installed=… tested=… status=…` — once at app boot
- `[harness version mismatch_notice] fired session=…` — when the per-launch notice surfaces
- `[harness version mismatch_notice] suppressed reason=…` — when conditions aren't met (`warn` off, already shown, status=match)
- `[drift banner] show name=…` / `[drift banner] hide` — pill visibility transitions

## Settings (rule 15)

One new key:

| Key | Default | Note |
|---|---|---|
| `harness.versionMismatch.warn` | `true` | One-time-per-launch notice when installed claude version doesn't match Glyph's tested-against pin. |

Settings → Claude Coverage gets a new "Claude CLI version" row (read-only display) + this toggle.

---

## What ships at end of Phase 5

✅ `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` const + `version_status()` helper + unit tests
✅ `glyph_get_claude_version` invoke command + frontend type
✅ "Claude CLI version" row in Settings → Claude Coverage with color-coded match/mismatch
✅ `harness.versionMismatch.warn` toggle (default on)
✅ One-time-per-launch session notice on mismatch
✅ `[drift banner]` show/hide observability
✅ `[harness version *]` observability
✅ Manual QA pass across every shipped flow

## Deferred to a later phase

- Fixture replay regression suite (Phase 5b when there's a regression worth catching)
- CI wiring (separate milestone — signing, secrets, badges)
- Persisted-across-launch dismiss state
- Anomaly detection beyond version mismatch
- `semver` crate dependency
