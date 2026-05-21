# 2026-05-22 — C3: App.tsx Extraction

## Status: SHIPPED (2026-05-22, commits 89f7f41..dc88987)

All five proposed extractions landed, each as its own commit:
1. `89f7f41 refactor(c3): extract useAccountSync from App.tsx`
2. `5baeef2 refactor(c3): extract useFindBar from App.tsx`
3. `79442d1 refactor(c3): extract useThemeHost from App.tsx`
4. `312d9d9 refactor(c3): extract PermissionFlow + usePermission from App.tsx`
5. `dc88987 refactor(c3): move KeybindingsModal + HooksModal to own files`

**Result:** App.tsx 24,177 → 23,093 lines (-1,084 lines, -4.5%).
Short of the aspirational <6,000-line target; the realistic ceiling
for "five conceptually-isolated extractions" was lower than the plan
expected because the hot zones (mega-effect session stream, render
tree of the chat surface, modal soup) are still in App. Stretch goal
**useSessionStream** is deferred to its own session and remains the
obvious next target.

**Deviations from plan:**
- Files are flat at `src/` (not `src/hooks/`, `src/components/`)
  per Yoav's call — matches the existing FindBar.tsx /
  RightSidebar.tsx / SettingsView.tsx convention.
- PermissionFlow split into two files (PermissionFlow.tsx +
  usePermission.ts) because Fast Refresh requires component files
  to export only components. The plan asked for one file but the
  tooling refused.
- The plan's third PermissionFlow target ("PermissionDialog
  component") didn't exist; only BypassConfirmModal was defined.
  Scope reduced accordingly.

**Verification:** type-check (`tsc -b`) clean, lint clean
(28 pre-existing warnings, 0 errors), all 50 backend tests + fixture
replay pass.

## Origin
Carried over from the comprehensive QA pass executed 2026-05-21
(`_plans/2026-05-21-qa-pass-execution.md`). That pass shipped every
other Critical/High/Medium/Low item except the structural extraction
because it does not fit in a single session and merits its own focused
treatment.

## Status at start of this plan

### Done (committed in 5417771..ba18a05)
- **C1**: CSP installed in `src-tauri/tauri.conf.json`. ✓
- **C2**: Asset protocol scope narrowed from `**` to four named roots. ✓
- **C4**: `tsconfig.app.json` `strict: true` enabled, 2 cascade errors
  fixed (React 19 JSX namespace, ClaudeCoverageSection wiring). ✓
- **C5**: Per-line `dir` + `textAlign` on user / assistant / thinking /
  blockquote bubbles. ✓
- **C6**: MCP permission audit log now records actual behavior. ✓
- **Hardcoded i18n extractions**: ExitPlanModeCard + Sidebar +
  FolderNode + FileViewerModal all routed through `t(…)`. ✓
- **H1**: 3 new fixtures (AskUserQuestion, ExitPlanMode, unknown-events).
  Fixture count 4 → 7, replay test passes. ✓
- **H3**: tokio / serde / serde_json / regex / uuid / log pinned to
  exact patch versions. ✓
- **H5 backend**: `handle_system`, `handle_assistant`, `handle_result`,
  MCP auth rejection — all enriched. ✓
- **H5 frontend**: session switch + settings open/close observability
  via watching refs. ✓
- **H6**: `[stream parse] malformed json line` WARN replaces silent
  drop. ✓
- **H7**: `npm test` script + ESLint step in CI. ✓
- **H8**: `aria-live="polite"` on streamed assistant bubbles. ✓
- **H9**: `contrastRatio` parses rgba/hsl/oklch/named via canvas. ✓
- **H10**: Status group gains a `contrastPair`. ✓
- **M1**: Hebrew abbreviation fixes (5 שעות · 7 ימים; שנ׳ for seconds). ✓
- **M7**: ESLint extended with stricter rules (28 warnings surfaced,
  0 errors). ✓
- **L3**: 30-minute timeout + auto-deny + WARN on MCP `rx.await`. ✓
- **L4**: `.gitattributes` with `eol=lf`. ✓
- **L6**: `ErrorPayload` capped at 4 KiB with UTF-8 boundary safety. ✓

### Verified false positives (no action needed)
- **H4** drift.rs mutex poison — lock is `Mutex<()>`, nothing to corrupt.
- **M2** ThemeInstallConfirm re-validation — `parseUserTheme` post-fetch
  is the actual boundary; confirm modal only shows URL.
- **M5** harness toggles in Settings — already shipped at
  `SettingsView.tsx:3225-3268`.

### Explicitly deferred (still pending after this commit batch)
- **C3** — **this plan**. App.tsx extraction.
- **`noUncheckedIndexedAccess`** — cascaded to 148 errors; own session.
- **M3** MCP server readiness handshake — race bounded by L3 timeout.
- **M4** Pre-spawn vision validation — substantial refactor.
- **M6** Error UI gaps (Find-bar invalid regex notice, Settings
  corruption banner).

## The C3 problem

`src/App.tsx` is **24,103 lines** with 475+ hooks in a single root
component. From the QA pass:

> "This is no longer 'needs cleanup.' This is structural. Two concrete
> symptoms already present:
>   - the agent flagged that `handleSend → fireSend → cwd` dependency
>     chain can stale-close when the user switches workspace
>     mid-composition. Tests don't cover this path because no test can —
>     the file is unmockable.
>   - Hardcoded Hebrew strings at `App.tsx:4097-4113` and English
>     'loading...' at `App.tsx:11450` bypass i18n entirely. They went
>     undetected because nobody can review a 24k-line file effectively."

The hardcoded-i18n bypasses were already fixed in the QA pass, but the
structural risk remains: any new feature lands in App.tsx by default.

## Goal

Extract at minimum five subsystems into their own modules so the next
feature reviewer can actually see what changed. Target: bring
`src/App.tsx` from 24,103 lines down to **< 6,000 lines** in this
session. Each extraction is its own conceptually-isolated unit.

## Proposed extraction order (cheapest → riskiest)

The audit identified these candidates:

1. **`src/hooks/useAccountSync.ts`** — account load + sync + Tauri-event
   subscription. Roughly `App.tsx:14424-14494` (post-extraction
   line numbers will have shifted; grep for the actual region). Pure
   custom hook, no JSX. Lowest risk.

2. **`src/hooks/useFindBar.ts`** — find-bar state machine + search
   engine wiring + scroll-into-view. Currently `App.tsx:14897-14923` +
   the scattered call sites that mutate find state. Already has a
   dedicated FindBar component; the missing piece is the host-side
   hook.

3. **`src/hooks/useThemeHost.ts`** — theme picker + user themes list +
   editor open/close + install-confirm state. Currently around
   `App.tsx:14792-15807`. Lifts the most state of the three.

4. **`src/components/PermissionFlow.tsx`** — the permission dialog +
   bypass-confirm pair. Currently inline `BypassConfirmModal` +
   `PermissionDialog` definitions with state lifted into App. Move the
   components AND the state into a single file behind a `usePermission`
   hook. Around `App.tsx:14757, 10007-10099`.

5. **`src/components/KeybindingsModal.tsx` + `HooksModal.tsx`** — both
   currently open from inline useState calls (`App.tsx:14828,
   16361-16421`). Self-contained modals; lowest-risk file move.

Stretch goal once the above lands cleanly:

6. **`src/hooks/useSessionStream.ts`** — the mega-effect that drives
   stream processing + queued-message drain + tool-result dispatch.
   `App.tsx:17646-18000+`. Touching this is high-risk; defer to its
   own session if the first 5 chew up the budget.

## How to approach each extraction

For each module:

1. **Identify the surface**: which `useState`, `useEffect`, `useCallback`,
   `useRef`, `useMemo` calls form the unit. What state does it OWN
   vs READ from elsewhere. What it EMITS back to App.
2. **Create the new file** under `src/hooks/` or `src/components/`.
   Mirror the structure of existing files in the same directory.
3. **Move the code verbatim** — don't refactor on the way out.
   Refactoring + extraction in the same change is how regressions slip
   in.
4. **Wire the hook/component back into App.tsx** at the original site.
   Keep the prop / context surface as narrow as possible.
5. **Type-check + lint after each extraction**, not at the end.
   `npx tsc -b && npm run lint`.
6. **Run the app in dev mode** after every 2-3 extractions and click
   through the affected surface. Static checks won't catch a regression
   where the extracted hook has a wrong dependency list.

## Stop conditions

- If `tsc -b` errors exceed 10 after an extraction, revert that
  extraction and pause.
- If the dev server fails to start after an extraction, revert that
  extraction and pause.
- If a single extraction is taking > 30 minutes of back-and-forth,
  the boundary is wrong — redraw it.
- If we hit the < 6,000-line target before all 5 extractions land, ship
  what's done and defer the rest.

## Out of scope for C3 session

- Renaming variables or "improving" code while extracting.
- Adding tests for the extracted hooks. (Useful but doubles the work;
  do it in a follow-up.)
- Changing the i18n shape, theme schema, or stream-event contract.
  Pure code motion only.
- `noUncheckedIndexedAccess` cleanup — its own session.
- M3, M4, M6 deferred items — their own session.

## Security section (rule 13)
Extractions are pure code motion. No new attack surface. The CSP
installed in commit ed28cd8 already binds the security floor.

## Observability section (rule 14)
Existing console.info logs travel with the code they describe; no new
logs needed unless an extraction surfaces a previously-hidden branch.

## Settings section (rule 15)
No new user-facing controls. Pure refactor.

## Rejected alternatives
- **Big-bang rewrite** — risk too high, no incremental verification.
- **Split by file size only (chop every 5k lines)** — produces modules
  with no conceptual boundary, harder to maintain than the monolith.
- **Wait for App.tsx to grow worse first** — every day delayed makes
  the extraction harder; the audit already showed it's blocking review.

## When this is done
Bring App.tsx below 6,000 lines and commit each extraction as its own
discrete commit (so a regression bisect can land precisely). Then
update `_plans/2026-05-21-qa-pass-execution.md`'s "Deferred" section
to mark C3 complete.
