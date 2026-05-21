# 2026-05-21 — QA Pass Execution

## Status: SHIPPED (2026-05-21, commits ed28cd8..ba18a05)
Three commits landed:
1. `ed28cd8 fix(security): enable CSP, narrow asset scope, log permission decisions, timeout MCP wait`
2. `f761bbf fix(rtl,i18n): per-line direction on multi-line bubbles + extract hardcoded strings`
3. `ba18a05 feat(qa): type-safety, observability, tests, CI, theme correctness, dep pinning`

**C3 (App.tsx extraction) shipped 2026-05-22** in commits 89f7f41..dc88987.
Five extractions landed (useAccountSync, useFindBar, useThemeHost,
PermissionFlow + usePermission, KeybindingsModal + HooksModal), each as
its own commit per the plan's bisect-friendly requirement. App.tsx is
down from 24,177 to 23,093 lines (-1,084). Detailed completion
checklist below.

## Goal
Execute the comprehensive QA audit findings from most critical to lowest, in one session, with verification at each step.

## Out of scope (deferred to dedicated sessions)
- ~~**C3 — App.tsx extraction (24,103 lines → modules)**: requires its own multi-session effort. Will save a separate plan.~~ **SHIPPED 2026-05-22** in commits 89f7f41..dc88987. Five extractions landed. App.tsx down from 24,177 → 23,093 lines (-1,084). Stretch goal (useSessionStream) deferred — own session.
- **noUncheckedIndexedAccess**: enabled briefly during Phase C, cascaded to 148 errors across hot paths. Reverted; `strict: true` alone landed cleanly. Migration belongs in its own session.
- **M3 — MCP server readiness handshake**: requires careful refactor of start_mcp_server return path so callers wait for the first health check. Deferred — the current race is rare and the timeout in L3 bounds the worst case.
- **M4 — Pre-spawn vision validation**: substantial refactor moving vision encode out of `tokio::spawn`. Deferred to its own PR.

## Verified false positives (did not action)
- **H4 — Mutex poison reset in drift.rs**: the lock is `Mutex<()>` (unit type); `into_inner()` recovers nothing of value. Gaps reload from disk inside the critical section. Safe as-is.
- **M2 — ThemeInstallConfirm re-validation**: the confirm modal runs BEFORE the fetch, so the theme name/label/description aren't yet available. `parseUserTheme` (the actual security boundary) runs post-fetch, pre-save. Architecture is sound.
- **M5 — harness toggles missing from Settings**: already shipped at SettingsView.tsx:3225-3268 for both `includeHookEvents` and `includePartialMessages`. The audit didn't see them.

## Sequenced execution (all phases DONE except where noted)

### Phase A — Security floor (ship-blockers) — DONE in ed28cd8
- ✅ **C1**: Restrictive CSP in `tauri.conf.json` (default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src bounded; connect-src bounded to anthropic + IPC; frame-src 'none'; object-src 'none').
- ✅ **C2**: `assetProtocol.scope` narrowed from `["**"]` to `["$APPLOCALDATA/**", "$APPDATA/**", "$RESOURCE/**", "$TEMP/**"]`.
- ✅ **C6**: `[mcp permission] respond` log records actual behavior + has_updated_input + has_message.

### Phase B — RTL + i18n (memory rules) — DONE in f761bbf
- ✅ **C5**: Per-line `dir` + `textAlign` on user/assistant/thinking/blockquote bubbles. `overallDir` removed everywhere; bubble containers use `dir="auto"`.
- ✅ **Hardcoded i18n bypasses**: ExitPlanModeCard (5 Hebrew strings) + Sidebar/FolderNode/FileViewerModal ("loading..."/"(empty)"/"Files") all routed through `t(…)`. New keys `modals.exitPlanMode.*` and `modals.sidebarTree.*` in both en.ts and he.ts.
- ✅ **H8**: `aria-live="polite"` + `role="article"` on streamed assistant bubbles.

### Phase C — Type safety — PARTIAL in ba18a05
- ✅ **C4**: `tsconfig.app.json` `strict: true` enabled. 2 pre-existing cascade errors fixed (JSX namespace, ClaudeCoverageSection wiring).
- ⏸ **`noUncheckedIndexedAccess`**: cascaded to 148 errors, deferred per the plan's stop condition. Own session needed.

### Phase D — Observability (rule 14) — DONE in ba18a05
- ✅ **H5 frontend**: session-switch + settings-open/close watching refs (not useCallback wrappers — keeps setState linter-stable).
- ✅ **H5 backend**: `handle_system` (subtype + tool/command/mcp counts), `handle_assistant` (has_text/text_len/has_thinking/thinking_redacted), `handle_result` (is_error/duration/cost/tokens), MCP auth rejection (http_method + uri + header_present).
- ✅ **H6**: `[stream parse] malformed json line bytes=X err=…` WARN replaces silent drop in `lib.rs`.

### Phase E — Tests + CI — DONE in ba18a05
- ✅ **H1**: 3 new fixtures added — AskUserQuestion, ExitPlanMode, unknown-events (compact_boundary + message_start + hook_event). Fixture count 4 → 7. Replay test passes.
- ✅ **H7**: `npm test` script wires lint + tsc + cargo lib + fixture replay. CI workflow runs ESLint after tsc. 3 pre-existing lint errors fixed (wrong eslint-disable, `\p{Cc}` regex, `src-tauri/target` excluded).

### Phase F — Theme + UX correctness — DONE in ba18a05 (M2 false positive)
- ✅ **H9**: `contrastRatio` extended via canvas-backed `parseAnyColorToRGB` — handles rgba, hsl, oklch, named colors, system colors.
- ✅ **H10**: Status group gets `contrastPair { fg: 'error-fg', bg: 'error' }`.
- ⏭ **M2**: Verified false positive. `parseUserTheme` already runs post-fetch as the security boundary; the confirm modal only shows URL info.

### Phase G — Polish — DONE in ba18a05 (M5 false positive, M6 deferred)
- ✅ **H3**: tokio / serde / serde_json / regex / uuid / log pinned to exact patch versions resolved by Cargo.lock at the time of the pass.
- ✅ **M1**: `5ש׳ · 7י` → `5 שעות · 7 ימים`; thinking elapsed `ש׳` (hours) → `שנ׳` (correct seconds abbreviation).
- ⏭ **M5**: Verified false positive. Toggles already shipped at `SettingsView.tsx:3225-3268`.
- ⏸ **M6**: Find-bar invalid-regex notice, theme-editor save error, settings corruption banner — deferred to own session.
- ✅ **M7**: ESLint extended with `no-implicit-coercion`, `eqeqeq` (smart), `no-explicit-any` (all warn). Surfaced 28 stylistic warnings (0 errors).

### Phase H — Low-priority cleanup — DONE in ed28cd8 + ba18a05
- ✅ **L3**: 30-minute timeout on `mcp.rs` permission `rx.await` with auto-deny + WARN log.
- ✅ **L4**: `.gitattributes` with `* text=auto eol=lf` (Windows script files keep CRLF).
- ✅ **L6**: `ErrorPayload` capped at 4 KiB via `cap_error_message` + `ErrorPayload::new` constructor with UTF-8 boundary safety.

### Critical structural — DONE 2026-05-22 in commits 89f7f41..dc88987
- ✅ **C3** (App.tsx extraction): five hooks/components carved out per `_plans/2026-05-22-c3-app-tsx-extraction.md`. App.tsx 24,177 → 23,093 lines (-1,084). Each extraction landed as its own commit for bisect precision. Stretch goal (useSessionStream) deferred.

### Deferred items (own plans needed)
- `noUncheckedIndexedAccess` migration
- M3 (MCP server readiness handshake) — race bounded by L3 timeout, low urgency
- M4 (Pre-spawn vision validation) — substantial refactor
- M6 (Error UI gaps)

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
