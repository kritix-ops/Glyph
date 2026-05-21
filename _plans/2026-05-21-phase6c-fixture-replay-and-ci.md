# Phase 6c — Fixture replay + CI

**Date:** 2026-05-21
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Capture mechanism shipped 2026-05-21 (this same day) as the prerequisite. Replay harness + CI wiring deferred — they're separate tooling decisions that warrant their own focused session.

---

## Why this exists

Phase 5's safety nets called for fixture replay + CI to catch regressions. Both were deferred at the time because:

- **Zero fixtures on disk.** No `_plans/fixtures/`, no `src-tauri/fixtures/`, no `.jsonl` anywhere.
- **Zero CI.** No GitHub Actions workflows, no test runner beyond local `cargo test` and `npx tsc --noEmit`.

Fixing both at once is a tooling decision, not a feature. This plan splits the work into three independent pieces that can ship in any order:

1. **Capture mechanism** (this session, 2026-05-21) — Glyph saves every stream-json line of a session to a `.jsonl` file when an opt-in setting is on. Already shipped; see "What shipped" below.
2. **Replay harness** (deferred) — `cargo test` task that reads fixture files, feeds each line through `dispatch::dispatch_stream_event`, and asserts against a golden output file.
3. **CI** (deferred) — GitHub Actions running `cargo test --lib`, `npx tsc --noEmit`, plus the replay harness once it exists.

---

## What shipped 2026-05-21 (capture only)

A new setting `harness.fixtureCapture.enabled` (default off). When on, every stream-json line claude emits is appended to:

```
<app-local-data>/glyph/fixtures/<session_uid>-<spawn_epoch_ms>.jsonl
```

One file per spawn (a new file per `start_session` call). Lines are the raw JSON claude wrote to stdout, no filtering, no reformatting — replay needs byte-faithful input.

Toggle in Settings → Claude Coverage. Logs:

- `[fixture capture] enabled session=… path=…` at spawn time
- `[fixture capture] disabled` when the setting is off

User-facing copy explicitly flags that capture files grow large (~1 MB / minute) and the user should sweep them periodically.

### Security / privacy notes

- Capture files contain everything claude sees and emits — including any text the model generates in tool inputs / outputs. Treat them as sensitive.
- The capture writes happen on the same Rust async runtime that owns the stream; if disk is slow or full, claude isn't paused (we drop the capture line + log a warning rather than back-pressuring the model).
- No automatic upload, no remote sync. Files stay on disk until the user removes them.

---

## What's deferred to a later session

### Replay harness (~2–3h)

Rust test target that:

1. Walks `<repo>/_plans/fixtures/` (a curated subset of captures, hand-picked for coverage — not the raw app-local-data dump).
2. For each `.jsonl`, opens a corresponding `.expected.json` describing the expected `sdk:*` event sequence.
3. Stubs the Tauri `app.emit` calls into a `Vec<EmittedEvent>` recorder instead of real IPC.
4. Feeds each fixture line through `dispatch::dispatch_stream_event`.
5. Asserts the recorder matches the expected sequence with structural equality (ignoring `session_uid` since that's per-run).

Storage shape proposal:

```
_plans/
  fixtures/
    01-system-init.jsonl
    01-system-init.expected.json
    02-bash-tool-use.jsonl
    02-bash-tool-use.expected.json
    03-askuserquestion-mcp.jsonl
    03-askuserquestion-mcp.expected.json
    …
```

Initial targets (≥6 fixtures):

- `system/init` (the slash-commands / tools / skills inventory shape we already lean on for drift).
- `assistant` text + token usage.
- `assistant tool_use=Bash` + matching `user tool_result`.
- `assistant tool_use=AskUserQuestion` followed by MCP `glyph:permission_request` flow.
- `rate_limit_event` (previously silent fall-through).
- `result success` (turn end + cost + rate limits).

### CI (~2–4h)

GitHub Actions workflow at `.github/workflows/test.yml`:

```yaml
on: [push, pull_request]
jobs:
  test:
    runs-on: windows-latest  # Glyph is Windows-first; macOS/Linux added later
    steps:
      - actions/checkout
      - actions/setup-node + npm ci
      - tsc --noEmit
      - actions/cache (cargo target dir)
      - cargo test --lib
      - (once replay harness exists) cargo test --test fixture_replay
```

Open questions that block CI:

- **Which runner?** Glyph is Windows-first (`tauri-pty` targets ConPTY). Tauri build on Windows runners is heavy (~20 min). For *unit tests only* a Linux runner is fine. For *integration tests* we likely need at least one Windows shard.
- **Cache key strategy.** Cargo's lockfile hash for the deps cache; `package-lock.json` hash for the npm cache. Standard.
- **Branch protections.** Should `main` require CI to pass before merge? Probably yes once CI is reliable.

None of these are hard, but each is a decision that lives outside this plan.

---

## Open questions for the deferred work

- **Should fixtures be committed to the repo?** Yes — they're test data, source-controlled. A `.gitattributes` `* eol=lf` rule prevents Windows line-ending churn.
- **How big can a fixture be?** Cap at 256 KiB per `.jsonl` so the repo doesn't bloat. Most flows fit easily.
- **PII in fixtures?** The capture preserves real claude output, which may contain workspace paths, MCP server names, etc. Before committing a fixture, run it through the existing `redact_bundle` regex (already used for crash reports) so paths/tokens are scrubbed.
- **Should the replay run on every spawn (continuous self-test)?** No — that's expensive. Keep it as a `cargo test` opt-in.

---

## What shipped at end of this milestone (capture only)

✅ `harness.fixtureCapture.enabled` setting (default off)
✅ Per-spawn `.jsonl` capture under app-local-data/glyph/fixtures/
✅ Settings toggle with size-warning copy
✅ Observability logs at spawn + per-write
✅ No automatic upload, no network, no PII redaction yet (defer to "before commit" workflow)

## Deferred

- Replay harness reading curated fixtures
- Golden-file `.expected.json` format + recorder
- GitHub Actions CI workflow
- Branch protection
- PII redaction pass on captures before they leave the user's machine
