# Workspace cwd routing + failed-resume corruption — bundled fix

Plan ID: `2026-05-26-workspace-cwd-and-resume-corruption`
Status: Drafted, approved by Yoav for one-PR scope (all four bugs).
Origin: User report 2026-05-26 — World-cup chat broke after picking aporia-status in a parallel window, then *kept* failing even after switching back. Logs showed two distinct failure modes back-to-back (cwd mismatch on attempt 1, ghost session ID on attempt 2). Investigation found 4 compounding bugs.

---

## 1. Goal

Open a claude-native session from anywhere → it resumes reliably regardless of which window opened it or what workspace that window was last on. A failed resume preserves the original session ID so the user can recover by fixing the wrong input (account / cwd), instead of permanently losing the pointer to their conversation.

---

## 2. Bugs in scope

### Bug A — sidebar/popout sessions inherit window cwd, not session cwd

Site: `handleOpenClaudeNative` ([src/App.tsx:23258-23275](src/App.tsx#L23258-L23275)) and `popOutClaudeNative` ([src/App.tsx:23449-23466](src/App.tsx#L23449-L23466)).

`ClaudeProjectSessionMeta` carries `projectDir` (the encoded directory name like `C--Projects-World-cup`) but no `cwd`. The new tab is born with `workspaceCwd = __defaultWorkspaceForNewSession` — the window's last picked workspace, not the session's actual cwd. `claude --resume <id>` then looks under the wrong project dir and fails with "No conversation found".

### Bug B — workspace picker stamps the active tab even when it owns a session

Site: `handleChooseWorkspace` ([src/App.tsx:17994-18001](src/App.tsx#L17994-L18001)).

Picking a workspace silently sets `workspaceCwd` on the active tab. If that tab already has a `claudeSessionId` pinned to a different folder, the next send breaks resume the same way Bug A does — but via direct user action this time.

### Bug C — `workspace.txt` is global

Site: `workspace_file_path` ([src-tauri/src/lib.rs:1944-1979](src-tauri/src/lib.rs#L1944-L1979)).

Every window writes to one shared `workspace.txt`. Each window only reads it once on mount. Net effect: closing any window and reopening it lands you in whatever workspace was last picked *anywhere*, not what that window was actually on. This is how Bug A keeps firing — your World-cup window reopens on aporia-status because a parallel window touched it.

### Bug D — failed `--resume` silently overwrites `claudeSessionId`

Sites: init handler ([src/App.tsx:19844](src/App.tsx#L19844)) and result/turn-end handler ([src/App.tsx:20408](src/App.tsx#L20408)).

When `claude --resume <id>` can't find the JSONL, claude doesn't refuse — it starts a fresh session and emits `system/init` with a brand-new session ID. Glyph's handler stamps that new ID onto the tab unconditionally. The original ID is permanently lost from tab state. Every retry produces a different ghost ID (whatever claude generated for that failed spawn). User cannot recover the real session by fixing cwd/account — the tab no longer references it.

**Highest severity** of the four. Fixes for A/B/C alone leave one mis-routed turn capable of corrupting the tab forever.

---

## 3. Non-goals

- ❌ Cleaning up the 130+ orphaned `state-session-*.json` files from popped-out windows. Separate plan.
- ❌ Surfacing a recovery UI for already-corrupted tabs ("hey, your saved session ID isn't on disk — want to scan for a likely match?"). The fix prevents new corruption; rescuing existing victims is a follow-up.
- ❌ Cross-window event broadcasting for workspace changes. Per-window isolation is the goal; we explicitly do NOT want Window B's pick to flow into Window A.
- ❌ Refactoring `ClaudeProjectSessionMeta` beyond adding `cwd`. The shape is stable across other callers.

---

## 4. Fixes

### Bug A — backend exports session cwd, frontend honors it

**Rust** ([src-tauri/src/lib.rs](src-tauri/src/lib.rs)):

1. Add `cwd: Option<String>` to `ClaudeProjectSessionMeta` at L6505. Camel-case-serialized to `cwd` for the frontend.
2. New helper `parse_session_cwd(preview: &str) -> Option<String>` — scans the head window for the first JSONL line carrying a top-level `cwd` string field, returns it. Mirrors the existing `parse_first_user_message` pattern.
3. In `scan_claude_project_dir` at L6753-6765, call the helper on the same `preview` we already read for title/search extraction. No extra disk reads.
4. Log: `log::info!("[glyph sessions claude] meta cwd resolved sid={} cwd={:?}", session_id, cwd)` per row when cwd parsed.

**TS** ([src/App.tsx](src/App.tsx)):

1. Add `cwd?: string | null` to the `ClaudeProjectSessionMeta` interface at L7979-7981.
2. In `handleOpenClaudeNative` L23268-23275 — set `workspaceCwd: meta.cwd ?? base.workspaceCwd` on the fresh session.
3. In `popOutClaudeNative` L23453-23460 — same.
4. Logs: `console.info('[glyph sessions claude] open native → cwd resolved', { sessionId, sessionCwd: meta.cwd, windowDefault: base.workspaceCwd, resolved })` so a failed resume can be traced back to which path was used.

### Bug B — picker creates a new tab when the active tab is session-bound

**TS** ([src/App.tsx](src/App.tsx)) `handleChooseWorkspace` L17980-18016:

After the dialog returns a path, branch on the active tab:
- If active tab has a `claudeSessionId` (i.e. it's bound to a real claude conversation) → don't stamp it. Create a fresh tab via `newSession()` with `workspaceCwd = result` and `setActiveUid(newUid)`. Update `globalDefaultWorkspace` and call `save_workspace` as today.
- If active tab has no `claudeSessionId` (empty tab) → keep current behavior: stamp the active tab.

Log: `console.info('[glyph workspace] picker active-tab session-bound → opening new tab', { activeUid, newUid, sessionId, newPath })` when the new-tab branch fires.

### Bug C — per-window `workspace.txt`

**Rust** ([src-tauri/src/lib.rs:1944-1979](src-tauri/src/lib.rs#L1944-L1979)):

1. Rename `workspace_file_path(app)` → `workspace_file_path_for(app, label)`. For `label == "main"` → `workspace.txt` (preserves existing data on upgrade). For other labels → `workspace-<sanitized-label>.txt`. Same label-sanitization rules as `state_file_path_for` at L1395-1398.
2. `load_workspace` and `save_workspace` take `webview: tauri::WebviewWindow` instead of `app: AppHandle`, so they can read the label. Matches `load_sessions`/`save_sessions` signature.
3. Log: `log::info!("[glyph workspace] save label={} path={}", label, path)` on save.

**TS** — no changes. The frontend already invokes `'load_workspace'` and `'save_workspace'` without args; Tauri injects the webview automatically.

**Migration note**: existing `workspace.txt` continues to be the "main" window's file. Popped-out / spawned windows start fresh with no workspace until first pick. Acceptable — they currently inherit "main"'s last pick on mount, which is the bug we're fixing.

### Bug D — guard `claudeSessionId` from failed-resume rotation

**TS** ([src/App.tsx](src/App.tsx)):

Both stamping sites get the same guard. Logic:

```
const incoming = payload.data?.session_id   // or payload.session_id at L20408
const existing = s.claudeSessionId
const allowFork = s.forkOnNextTurn === true   // intentional fork
const isColdStart = existing == null

let nextClaudeSessionId: string | null
if (incoming && (isColdStart || allowFork || incoming === existing)) {
  nextClaudeSessionId = incoming
} else if (incoming && existing && incoming !== existing) {
  // Bug D guard: failed-resume rotation. claude couldn't find `existing`,
  // started a fresh session under `incoming`. Refuse to follow — preserve
  // the original so the user can recover by fixing cwd/account.
  console.warn('[stream init] session_id rotation refused', {
    sessionUid: payload.session_uid,
    ours: existing,
    claudeOffered: incoming,
    reason: 'no resume_id match and not a fork',
  })
  nextClaudeSessionId = existing
} else {
  nextClaudeSessionId = existing
}
```

Both call sites use this. The `incoming === existing` branch is the common case for successful resumes (claude echoes back the same ID we asked for).

**Side effect**: the sdk:error "No conversation found" still surfaces, so the user knows the turn failed. They get a clean recovery path: fix the workspace via tabstrip context menu, retry. No ghost-session corruption.

---

## 5. Settings audit (CLAUDE.md rule 15)

None of the four fixes introduces user-facing behavior that needs a settings toggle. All four are correctness fixes — there is no "I want my session IDs to be quietly stomped" preference worth exposing. No new keys in `glyphSettings`.

---

## 6. Observability (rule 14)

New logs (all namespaced):
- `[glyph sessions claude] meta cwd resolved …` (Rust, per-row at sidebar scan)
- `[glyph sessions claude] open native → cwd resolved …` (TS, sidebar click)
- `[glyph sessions claude] pop out → cwd resolved …` (TS, drag-out)
- `[glyph workspace] picker active-tab session-bound → opening new tab …` (TS, Bug B branch)
- `[glyph workspace] save label=… path=…` (Rust, Bug C)
- `[stream init] session_id rotation refused …` (TS, Bug D guard fires)

Existing logs preserved:
- `[stream spawn] --resume sid=… account=… cwd=…` (Rust, already there — gold-standard log for debugging this class)
- `[glyph workspace] picker set …` (TS, existing path)

This means a future "session won't resume" report can be diagnosed from log lines alone: which cwd was passed, which account routed, which ID was asked, and whether a rotation was refused.

---

## 7. Security (rule 13)

- **Bug A**: `meta.cwd` is parsed from a JSONL Glyph itself spawned (or a legacy terminal claude spawn). Path is trusted relative to user-owned home. We use it as a tab label / spawn-cwd, never as a filesystem operation target. No new attack surface.
- **Bug B**: refusing to stamp an existing session-bound tab is purely defensive. Eliminates a confused-deputy: "user picked folder X, tab now claims folder X but its session is for folder Y, next turn silently misroutes."
- **Bug C**: per-window `workspace.txt`. Label sanitization is the same belt-and-suspenders as the existing per-window state files (L1395-1398). No path traversal vector.
- **Bug D**: refusing claude's rotated session ID strictly prevents tab state from drifting to a session the user did not author. Mild security improvement (less surprising tab/session association); no downside.

---

## 8. Pricing (rule 8)

None. Pure local file routing + UI behavior. No paid services touched.

---

## 9. QA plan (rule 6)

### Golden paths
- [ ] Bug A: Open Glyph in workspace `aporia-status`. Right-sidebar shows a `World cup` session row. Click it → new tab is born with workspaceCwd = `C:\Projects\World cup`. Send a message → resume works.
- [ ] Bug A pop-out variant: drag the same row out → new window's tab is born with workspaceCwd = World cup, not aporia-status.
- [ ] Bug B: With a session-bound tab active, pick a different workspace via the workspace pill → a NEW tab opens on the new workspace; the original tab is untouched and still resumable.
- [ ] Bug C: Pick workspace X in Window 1, pick Y in Window 2, restart Glyph → Window 1 reopens on X, Window 2 on Y.
- [ ] Bug D: In a tab with a valid `claudeSessionId`, manually corrupt the cwd (set workspace to a wrong folder via tabstrip context menu). Send → SDK error "No conversation found". `claudeSessionId` is **unchanged**. Switch workspace back via tabstrip → send again → resume succeeds.

### Regression — must NOT break
- [ ] Cold tab (no `claudeSessionId`) gets its `claudeSessionId` stamped on first init as before.
- [ ] `--fork-session` (Branch keep-context) still produces a new session ID and stamps the tab correctly.
- [ ] Empty workspace picker (active tab has no `claudeSessionId`) still stamps the active tab — no surprise new-tab.
- [ ] Existing `workspace.txt` is still read for the `main` window (no data loss on upgrade).
- [ ] Sidebar sessions list still loads under realistic latency budgets (no extra disk reads, only one extra JSON field parsed from the same preview window).

### Edge cases
- [ ] Session JSONL with no `cwd` field anywhere in the head window → `meta.cwd = None`, tab falls back to window default (current behavior preserved).
- [ ] Window labels with weird characters (popped-out windows) → sanitization works, no path escape.
- [ ] Two rapid sends after a failed resume → both refused-rotation logs fire, tab's original ID preserved through both.
- [ ] Account-pinned routing still works correctly when `meta.accountId` and `meta.cwd` are both set (no interference between the two routing axes).

---

## 10. Rollout

Single PR. No flag — these are correctness fixes that should ship to everyone. Reversibility: each fix is self-contained (file-local), git revert covers any individual issue.

After merge, the orphaned 130+ `state-session-*.json` files surface as a separate cleanup plan.
