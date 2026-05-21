# 2026-05-21 — QA Pass Execution

## Goal
Execute the comprehensive QA audit findings from most critical to lowest, in one session, with verification at each step.

## Out of scope (deferred to dedicated sessions)
- **C3 — App.tsx extraction (24,103 lines → modules)**: requires its own multi-session effort. Will save a separate plan.
- **noUncheckedIndexedAccess**: enabled briefly during Phase C, cascaded to 148 errors across hot paths. Reverted; `strict: true` alone landed cleanly. Migration belongs in its own session.
- **M3 — MCP server readiness handshake**: requires careful refactor of start_mcp_server return path so callers wait for the first health check. Deferred — the current race is rare and the timeout in L3 bounds the worst case.
- **M4 — Pre-spawn vision validation**: substantial refactor moving vision encode out of `tokio::spawn`. Deferred to its own PR.

## Verified false positives (did not action)
- **H4 — Mutex poison reset in drift.rs**: the lock is `Mutex<()>` (unit type); `into_inner()` recovers nothing of value. Gaps reload from disk inside the critical section. Safe as-is.
- **M2 — ThemeInstallConfirm re-validation**: the confirm modal runs BEFORE the fetch, so the theme name/label/description aren't yet available. `parseUserTheme` (the actual security boundary) runs post-fetch, pre-save. Architecture is sound.
- **M5 — harness toggles missing from Settings**: already shipped at SettingsView.tsx:3225-3268 for both `includeHookEvents` and `includePartialMessages`. The audit didn't see them.

## Sequenced execution

### Phase A — Security floor (ship-blockers)
- **C1**: Set restrictive CSP in `tauri.conf.json`. Start with `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://api.anthropic.com http://127.0.0.1:* http://localhost:*; frame-src 'none'; object-src 'none'`. Verify dev + build still work.
- **C2**: Narrow `assetProtocol.scope` from `["**"]` to the actual asset surface (app-local-data for attachments, resource dist for the bundle).
- **C6**: Fix `lib.rs:2036-2040` MCP permission log to include the actual behavior, tool_use_id, and message-presence — not just `behavior_len`.

### Phase B — RTL + i18n (memory rules)
- **C5**: Fix `App.tsx` bubble per-line alignment at user bubble (3022) and at every assistant/system multi-line render that uses `lineAlign`. Compute alignment per line from `detectDir(line)`, not from `overallDir`.
- **Hardcoded i18n bypasses**: extract `App.tsx:4097, 4108, 4110, 4112, 4113` (Hebrew) and `11450, 11452` (English) into i18n keys.
- **H8**: Add `aria-live="polite"` and `aria-atomic="false"` to the assistant message bubble container so screen readers announce streamed responses.

### Phase C — Type safety
- **C4**: Enable `strict: true` and `noUncheckedIndexedAccess: true` in `tsconfig.app.json`. Run `tsc -b` and fix every cascade error in this session. Do not introduce `// @ts-expect-error` or `any` to silence them.

### Phase D — Observability (rule 14)
- **H5 frontend**: Add namespaced logs to switch-session, open-settings, install-theme-deep-link, attachment-pick, tab-split frontend state, sidebar-resize-end.
- **H5 backend**: Add logs to `handle_assistant` (has_text/has_thinking/usage), `handle_result` (is_error/cost/tokens), `handle_system` (subtype/tools/commands counts), MCP auth-rejection (method), `start_session` (final spawn args), drift banner show/hide.
- **H6**: Add `log::warn!("[stream parse] malformed json line bytes={}", ...)` in `lib.rs` at the silent-drop site (~740-743).

### Phase E — Tests + CI
- **H1**: Add fixtures for AskUserQuestion, MCP permission bridge, ExitPlanMode, malformed JSONL. Bring fixture count to 8.
- **H7**: Add `"test"` script in `package.json` that runs `tsc -b && eslint . && cargo test --manifest-path src-tauri/Cargo.toml`. Add eslint step to CI workflow.

### Phase F — Theme + UX correctness
- **H9**: Extend `contrastRatio` to parse `rgba()`, `oklch()`, `hsl()`. Today only hex works.
- **H10**: Add `contrastPair` entries for success/warning/error/info slot groups in `ThemeEditor.tsx` SLOT_GROUPS.
- **M2**: Re-validate `id`/`label`/`description` against the schema regex at the modal boundary in `ThemeInstallConfirm.tsx`.

### Phase G — Polish
- **H3**: Pin Cargo deps to exact patch versions (tokio, regex, serde_json, uuid, serde, log).
- **M1**: Fix Hebrew abbreviations in `he.ts:107, 416`.
- **M5**: Surface `harness.includeHookEvents` and `includePartialMessages` toggles in Settings.
- **M6**: Add error UI for find-bar invalid regex; theme-editor save failure; settings corruption banner.
- **M7**: Extend ESLint to `tseslint.configs.strict` + add `no-floating-promises`.

### Phase H — Low-priority cleanup
- **L3**: 30-minute timeout on `mcp.rs` permission `rx.await` with auto-deny + WARN log.
- **L4**: Add `.gitattributes` with `* eol=lf` to prevent fixture CRLF churn on Windows.
- **L6**: Cap `ErrorPayload` strings at 4 KB.

## Stop conditions
- If `tsc -b` cascade in Phase C exceeds 30 errors, pause and re-scope.
- If any Critical fix breaks dev startup, revert and re-evaluate.
- If session token budget gets tight, finish current phase cleanly and stop.

## Security section (rule 13)
- Every change in Phase A is itself a security hardening. Do not introduce permissive fallbacks ("unsafe-eval allowed if not set").
- Phase E (fixtures) must not include real API tokens, real conversation content, or real file paths from the user's machine.

## Observability section (rule 14)
- Every new log line follows `[area step]` namespacing with VALUES not booleans.
- No log line includes API keys, MCP auth tokens, file paths under user-home, or full prompt/response content.

## Settings section (rule 15)
- New toggles added in Phase G land in the existing Harness/Diagnostics section of `SettingsView.tsx`. No new top-level category.

## Rejected alternatives
- "Do everything including C3 App.tsx in one session" — rejected by user (defer-C3, do-C4 selected).
- "Critical only, stop after C6" — rejected; user wants full top-to-bottom sweep.
