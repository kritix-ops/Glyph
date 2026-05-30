# CLI Version Handling: Stop the Pin From Lying

Approved by LLM Council on 2026-05-29 against the Option A (in-app auto-updater) proposal.

## Background

Glyph hand-stamps a `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` constant in [src-tauri/src/harness.rs:161](../src-tauri/src/harness.rs#L161) and surfaces a soft warning in Settings → Claude Coverage when the installed CLI drifts past the pin. The CLI auto-updates itself on its own cadence. Yoav installed nothing manually and ended up on 2.1.156 while the pin still said 2.1.142. The warning users see is therefore not "your CLI is broken." It's "Glyph's pin lies because nobody bumped a const."

The council pressure-tested an in-app auto-updater (Option A) and rejected it: it builds a UI for a feature (`claude update`) that already runs without Glyph, owns a Windows .exe-lock failure mode that cannot be solved in-process, and ties Glyph to someone else's installer output format. The council's recommended path is below.

## Goals

1. Eliminate the false-positive "newer than tested-against" warning. Newer is not a problem; warning about it teaches users to ignore the panel.
2. Keep the safety net that catches real breakage (a CLI version whose stream-json contract Glyph cannot parse).
3. Remove the "I forgot to bump the const" failure mode structurally, not by remembering harder.
4. Provide a clear, one-line affordance for the rare manual-update case. No subprocess orchestration.

## Constraints

- Windows is the primary dev target; macOS + Linux must build.
- Glyph's renderer CSP allows `connect-src` only against `api.anthropic.com` and localhost. Any web probe runs from Rust ([src-tauri/src/changelog_probe.rs](../src-tauri/src/changelog_probe.rs) is the existing precedent).
- Glyph never downloads, signs, or installs the CLI binary itself. Delegates to Anthropic. Same pattern as the bundled `gh.exe` decision in [_plans/2026-05-23-github-management.md](2026-05-23-github-management.md).
- No silent network calls without a user-visible setting controlling them.

## Requirements

- A user opening Settings → Claude Coverage on a freshly auto-updated CLI sees no warning.
- A user on a CLI version that genuinely breaks Glyph (event-shape change, removed required tool, new permission protocol) sees a precise, actionable banner naming what changed.
- A maintainer (Yoav) does not have to hand-edit a const after every Glyph release to keep the panel honest.
- Observability per rule 14: every probe + verdict logged with a `[cli compat]` namespace from day one.

## Chosen Approach: Two Phases

### Phase 1: Bump the pin now (this PR)

Smallest possible change. Buys time for Phase 2 without leaving the warning broken for Yoav today.

- Bump `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` from `"2.1.142"` to `"2.1.156"` at [src-tauri/src/harness.rs:161](../src-tauri/src/harness.rs#L161).
- Verify Glyph's existing safety nets stay green:
  - `cargo test --lib --no-fail-fast` (covers the `version_status` cases and the harness classifier)
  - `cargo test --test fixture_replay --no-fail-fast` (covers the dispatch parser against the 7 captured fixtures)
- Smoke test: run `claude --print --output-format stream-json` once against 2.1.156 and visually confirm the `system/init` event still carries `claude_code_version`, `tools[]`, `slash_commands[]`, `mcp_servers[]` in the shape Glyph expects. New tool names (e.g. `Workflow` from 2.1.154) will land in the `Unknown` classifier bucket by design. That's not a break.
- Leave the date-stamped historical comments in lib.rs alone (e.g. "Verified empirically on 2026-05-16 against `claude 2.1.142`"). Those are factual claims about what was tested when, not synonyms for the pin.

Out of scope for this PR: any UI, settings, or architecture change. One-line const bump plus the verification log.

### Phase 2: Replace the lying pin (follow-up PR)

The structural fix. Designed to be implemented in one or two focused PRs after Phase 1 ships.

**2a. Two-part compatibility check.** Replace the single hand-stamped pin with:

- A **`GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION`** floor (the lowest CLI version Glyph is known to work against). Warn only when `installed < floor`. The floor moves upward only when Glyph drops support for an old behavior; it never tracks the latest release.
- A **runtime capability probe** at startup that runs a fixed micro-prompt through `claude --bare --print --output-format stream-json` and asserts the `system/init` envelope shape. `--bare` skips SessionStart hooks, LSP startup, and plugin load: the probe is validating the envelope, not exercising user side effects. Cache the verdict keyed by the installed version string so the probe runs once per CLI version, not once per Glyph launch. If the probe fails, show one precise banner naming the missing field. If it succeeds, say nothing.

Banner copy on probe failure (lazy-user friendly):

> Claude CLI 2.1.180 changed an event shape Glyph relies on (`system/init.tools` missing). Glyph last verified 2.1.156. [Report] [Continue anyway]

**2b. CI auto-bump.** A scheduled GitHub Actions workflow (weekly) checks npm for a newer `@anthropic-ai/claude-code`, edits the `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` upper marker (NOT the floor, which only moves when Glyph drops support), runs `cargo test --lib --test fixture_replay` against the new value, runs a **live CLI smoke check** (`npm install -g` the new version, confirm the binary lands on PATH, confirm `claude --version` reports the bumped value), and if everything is green opens a PR for one-click merge.

Supply-chain mitigation: before reading the version, the workflow fetches the full `npm view --json` metadata and asserts the `name` field equals `@anthropic-ai/claude-code`. This catches the typosquat / redirect class of registry tampering. Full tarball signature verification is deliberately deferred: npm registry signatures are not yet stable enough for automation without a meaningful false-positive rate, and Yoav's manual PR review is the real merge gate.

What CI cannot validate: a real `claude --print` stream-json probe requires an Anthropic OAuth token in repo secrets, which we explicitly do not ship (rule 13: minimize attack surface). The runtime probe on Yoav's machine is the live-validation safety net; CI is a maintenance helper that keeps the upper marker fresh without rubber-stamping breakage.

**2c. One-line manual-update affordance.** A help line in the Coverage panel: *"The Claude CLI updates itself automatically. To force an update now, run `claude update` in a terminal."* Copy-button on the command. No spawn, no streaming panel, no lock detection, no new attack surface.

## Rejected Alternatives (from council)

- **Option A (proposed): In-app auto-updater that spawns `claude update`.** Fatal flaws: wraps a subprocess whose stdout format Anthropic owns and can change in any patch release; Windows .exe-lock detection is unsolvable in-process (TOCTOU plus background claude daemons / VS Code extensions / the CLI's own self-updater); encourages users to drift past Glyph's tested surface; creates a support liability dressed as a feature.
- **Option B (notification-only): "v2.1.158 is available; run `claude update`".** Closer to right, but still treats "newer than pin" as actionable noise. Phase 2 generalizes this: only warn on real breakage, not version drift.
- **Option C (Glyph owns download/install).** Recurring security and packaging surface for zero gain over Anthropic's first-party updater. No advisor advocated for it.
- **Expansionist's "CLI lifecycle platform" (per-workspace CLI versions, side-by-side installs, community compatibility matrix, rollback).** Out of scope: violates the renderer CSP, fights the CLI's own updater, and answers a question nobody asked. Could be a future direction if a real demand signal appears.

## Security (rule 13)

- **No subprocess updates.** Phase 1 changes a const; Phase 2 adds a capability probe (read-only `claude --print`) and a static help line. Glyph never invokes `claude update` itself.
- **Probe input is fixed.** The micro-prompt for the capability probe is a hardcoded constant (e.g. `"return ok"`) with no caller-provided substring → no prompt injection surface inside Glyph's own probe.
- **Probe runs in the user's existing CLI install.** Same privilege as a normal Glyph session; no escalation. Probe output is parsed with the same hardened code path as live sessions.
- **CI auto-bump runs in GitHub Actions, not on user machines.** The auto-bump pulls from the official npm registry only, verifies the tarball name matches `@anthropic-ai/claude-code`, and produces a PR Yoav must approve. No direct push to main.
- **No new network calls from the renderer.** Probe is Rust-side; the help line is static text.
- **No telemetry phoning home about installed CLI versions.** The Phase 2 design intentionally does not send the probe verdict to any Glyph-controlled server.

## Observability (rule 14)

Every probe + verdict logged with the namespace `[cli compat]`. Concrete lines:

- `console.info('[cli compat] floor check installed=X floor=Y verdict=...', { installed, floor })`
- `[cli compat] probe begin cli_version=X cache_hit=Y`
- `[cli compat] probe result cli_version=X status=ok|missing-field|parse-error fields_checked=[...]`
- `[cli compat] banner shown reason=floor-violation|probe-failure detail=...`
- Rust mirror: `log::info!("[cli compat] probe result cli_version={X} status={status}");`

Phase 1 inherits the existing `[glyph auth] startup preflight result=...` log line that already captures the installed version. No new logs required for Phase 1.

## Settings (rule 15)

- Phase 1: no new settings.
- Phase 2: one new toggle in the Coverage group: **"Run compatibility check on each new CLI version"** (default ON). Off disables the probe entirely; the floor check still runs because it's pure version math with no network or subprocess cost. Surfacing this respects users who want zero subprocess noise on startup but still want the floor warning if their CLI is genuinely too old.

Out of scope on purpose: a "check for updates on startup" toggle. There is no startup update check in this design. The CLI's own auto-updater handles that. Adding a toggle would imply a feature that doesn't exist.

## Lazy-User Walkthrough (rule 10)

Phase 2 from the user's seat:

1. CLI auto-updates from 2.1.156 → 2.1.158 overnight. User notices nothing.
2. User opens Glyph the next morning. The capability probe runs once in the background (empirically ~4s with `--bare` on 2.1.156 on Windows; cold-cache only, subsequent launches hit the disk cache and run in milliseconds). System/init shape unchanged. Coverage panel shows the green "compatible" pill. No banner.
3. Three weeks later, CLI auto-updates to 2.1.180 which removes a field Glyph relies on. Probe fails. Banner appears with the exact field name. User clicks **Continue anyway** and Glyph runs in degraded mode. User clicks **Report** and a GitHub issue template opens prefilled with the probe verdict. User does not have to know what stream-json is.
4. User is somehow on CLI 1.0.5 (below the floor). The floor banner says *"Claude CLI 1.0.5 is older than Glyph's minimum supported version (2.0.0). Some features will be unavailable. Update via `claude update` in a terminal."* Copy-button on the command. No spawning.

## Resolved Decisions (2026-05-31)

- **Floor value:** shipped `2.1.0`. Matches the existing `MIN_CLAUDE_VERSION` that already gates the auth subcommand surface.
- **Micro-prompt:** shipped `"ok"`. Two characters, deterministic, the probe kills the subprocess on first `system/init` so the assistant never streams a response.
- **Probe timing:** the original `<2s on cold cache` target was not empirically met. Without `--bare` the probe takes ~25s on Windows with three SessionStart hooks installed; with `--bare` (skip hooks/LSP/plugins) it takes ~4s. Shipped with `--bare`. The 2.1.156 stream still carries every required field under `--bare`, verified 2026-05-31.
- **CI auto-bump PR shape:** shipped as a minimal const-only diff. Cargo lib + fixture replay + live CLI smoke (npm install + `claude --version`) gate the PR creation. Manual review remains the merge gate.
- **CI auto-bump target:** bumps `GLYPH_TESTED_AGAINST_CLAUDE_VERSION` (upper marker, informational), not `GLYPH_KNOWN_GOOD_MIN_CLAUDE_VERSION` (floor, only moves when Glyph drops support). The plan's earlier wording ("bumps the floor") was sloppy; the implementation reflects the correct two-marker design.
- **Phase 2 timing:** shipped as a series of focused follow-up commits after Phase 1, not bundled. Each commit is independently buildable and reviewable.

## Status (2026-05-31)

Phase 1 and Phase 2 (2a + 2b + 2c) are shipped, plus the items 1-3 follow-up (probeCompat toggle, manual recheck button, Report + Continue-anyway actions) and the finish-all polish (`--bare` flag on the probe, npm package-name verification + live CLI smoke in the auto-bump workflow).

Commits on `main`:

- `dcec620` Phase 1: pin bump to 2.1.156.
- `35965da` Phase 2a: floor + probe compat enum + UI swap.
- `622edb6` Phase 2b: cli_probe module + on-disk cache + 15 unit tests.
- `221ce60` Phase 2c: weekly auto-bump CI workflow.
- `4b80fdb` Items 1-3 follow-up: probeCompat toggle, manual recheck, report+dismiss buttons.
- (this commit) Finish-all polish: probe `--bare`, npm name check, live CLI smoke step.

Open polish items (not blocking, not scoped into this plan):

- Capture a fresh `system/init` fixture from 2.1.156 to add explicit fixture replay coverage for the new `hook_started` / `hook_response` event subtypes. The unknown-event path handles them at runtime already.
- First run of the CI auto-bump workflow: fires next Monday 06:00 UTC automatically, or trigger via Actions → cli-auto-bump → Run workflow to validate the YAML + token permissions sooner.
