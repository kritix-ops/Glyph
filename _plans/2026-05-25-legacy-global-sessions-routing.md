# Legacy `~/.claude/projects/` sessions — how Glyph should handle them under multi-account routing

Plan ID: `2026-05-25-legacy-global-sessions-routing`
Status: Drafted, awaiting decision on Option A vs E. No code touched yet.
Origin: Follow-up to the 2026-05-25 fix for the "No conversation found with session ID: …" SDK error. The fix carries the source account through `ClaudeProjectSessionMeta` so sessions found under `accounts/<uuid>/projects/` resume under the correct `CLAUDE_CONFIG_DIR`. Sessions found in the **global** `~/.claude/projects/` root still fail to resume — that's the gap this plan closes.

---

## 1. Goal

A Glyph user with pre-Glyph terminal claude sessions in `~/.claude/projects/` should never see a session row in the right sidebar that looks clickable but fails with "No conversation found with session ID: …" when opened. The current behavior is the worst possible UX (rule 10): the row shows, the user clicks, claude errors. We either stop showing them, give the user an honest way to resume them, or both — with the per-account isolation invariant (the whole point of v0.5) preserved or explicitly traded off behind informed consent.

---

## 2. Non-goals

- ❌ Migrating JSONLs out of `~/.claude/projects/`. Anthropic owns that tree; Glyph never writes to it (rule 13, repeatedly enforced in lib.rs).
- ❌ A general "import session from anywhere" feature. Only the legacy global root is in scope.
- ❌ Surfacing `claude --resume` parity with the terminal binary as a separate command path. If the in-app sidebar can't honor a session, the user can still terminal-resume it manually; we don't need to reproduce the terminal UX.
- ❌ Cross-account sharing or session export. Those are real product asks but separate plans with their own threat models.

---

## 3. Context: where the gap lives

After the 2026-05-25 fix:
- `ClaudeProjectSessionMeta.account_id` is `Some(uuid)` for any session found under `accounts/<uuid>/projects/`. `start_session` routes those to the correct `CLAUDE_CONFIG_DIR` and resume succeeds.
- `ClaudeProjectSessionMeta.account_id` is `None` for sessions found under `~/.claude/projects/`. The frontend falls back to `base.accountId = __currentWindowAccountIdForNewSession` (window default). `start_session` calls `glyph_claude_command_for(default_id)` which pins `CLAUDE_CONFIG_DIR = accounts/<default>/`. claude searches under that dir, doesn't find the JSONL (it's in `~/.claude/projects/`), and errors with "No conversation found with session ID: …".

The reason `glyph_claude_command_for` always pins `CLAUDE_CONFIG_DIR` is Phase 0.5's per-account isolation: each account has its own credential, its own projects/, its own settings. A "global" spawn would dip into `~/.claude/.credentials.json`, which may or may not even contain a usable token (depends on whether the user ever ran `claude login` outside Glyph). That's the architectural tension this plan navigates.

---

## 4. UX scenarios (the lazy-user lens, rule 10)

Three personas this plan has to serve:

1. **Adopted-Glyph-fresh (no terminal history)**: `~/.claude/projects/` is empty or near-empty. Doesn't notice or care.
2. **Adopted-Glyph-after-terminal-use (has a few legacy sessions)**: Sees a handful of rows in the sidebar that fail to open. Currently confused. After this plan: either they're hidden (no confusion) or they open via an honest "this is legacy" affordance.
3. **Power user with deep terminal history (Yoav-shaped)**: Has many `~/.claude/` sessions, some of which they actually want to keep using inside Glyph. Wants in-app access; willing to accept a documented isolation tradeoff to get it.

The plan has to be clean for personas 1+2 by default and not punish persona 3.

---

## 5. Alternatives

### Option A — Filter global-root sessions out of the sidebar

**Approach**: In `glyph_list_claude_project_sessions` and `glyph_list_all_claude_project_sessions`, drop any row whose `account_id is None` before returning. The sidebar never sees them.

**Pros**:
- Trivial: ~6 lines of Rust. Zero new TS code.
- Preserves the per-account isolation invariant absolutely.
- No new attack surface, no new toggle, no consent prompt.
- Resolves the "shows but errors" UX rot completely.

**Cons**:
- Persona 3 loses in-app visibility of terminal-era sessions.
- Recovery path is "terminal: `claude --resume <id>`" — possible but discoverable only if the user already knows.

**Security**: Strictly improving. Removes the only routing path that could ever land on a session whose origin we can't authenticate to an account.

**Observability**: One `log::info!("[glyph sessions claude] filtered global-root sessions count={}", n)` so we can see how often this kicks in.

**Settings audit**: No setting introduced.

---

### Option B — Show with a "can't resume" hint, disable click/popout

**Approach**: Keep global-root rows in the list with a `kind: "legacy"` tag. Frontend renders them greyed out with a tooltip ("Legacy terminal session — open in `claude --resume <id>` from your terminal"). Click is a no-op; right-click only offers "Copy session ID" and "Reveal in Explorer".

**Pros**:
- Visibility preserved for personas 2 and 3.
- No isolation hole.

**Cons**:
- Worst-of-three UX: the row is right there but inert. A lazy user clicks, nothing happens, confusion (rule 10 violated).
- New rendering path, new copy, two clicks of disabled-state styling. More code for a worse outcome.
- Doesn't actually let persona 3 do anything useful in-app.

**Security**: Same as A.

**Observability**: A render-time log when a legacy row is shown is overkill. Skipped.

**Settings audit**: No setting introduced.

---

### Option C — Migrate global-root JSONLs into a designated account on first scan

**Approach**: At app start, copy each `~/.claude/projects/<dir>/<id>.jsonl` into `accounts/<chosen-account>/projects/<dir>/<id>.jsonl`. Mark each file as migrated in a sidecar so we don't re-copy.

**Pros**:
- Sessions become first-class Glyph sessions. Full UX parity.

**Cons (this is where this option dies)**:
- Touches user-owned files outside Glyph's documented scope. The codebase explicitly reserves `~/.claude/projects/` as Anthropic-owned, read-only (see lib.rs:21531-21532 and rule 13).
- Migration requires choosing **which** account inherits the legacy session. The original session had no account; the choice is arbitrary and may not match the credential that actually authored it.
- Doubles disk usage for every migrated session (one copy in `~/.claude/`, one in `accounts/<uuid>/`).
- If we delete the source after copying to preserve disk, the user's terminal `claude --resume` can no longer find it — Glyph silently broke an external tool.
- Surprising behavior: opening Glyph silently moves files. Even with a consent prompt, this is invasive.

**Security**: Negative — Glyph starts writing to a tree it previously promised to leave alone.

**Verdict**: Reject. Not worth pursuing.

---

### Option D — Add a `null` routing mode that doesn't pin `CLAUDE_CONFIG_DIR`

**Approach**: New helper `glyph_claude_command_global(app)` (or extend `glyph_claude_command_for` to accept `None`) that builds the command without setting `CLAUDE_CONFIG_DIR`. claude falls back to its default `~/.claude/`. Sessions in `~/.claude/projects/` resume natively.

**Pros**:
- Persona 3 gets in-app access with no file movement.
- Single new code path, ~30 lines of Rust.

**Cons**:
- Pokes a hole in the per-account isolation model that v0.5 was built to enforce.
- The "global" spawn uses `~/.claude/.credentials.json` — which may be empty (user never ran `claude login` outside Glyph), or may be a credential the user hasn't thought about in months. The auth context is opaque to Glyph.
- `--setting-sources project,local` still excludes the user-level settings, so the spawn behaves differently from a true terminal-`claude` spawn anyway. The "global" mode is a Frankenstein — neither isolated nor truly terminal-parity.
- Council's v0.5 isolation arguments need to be re-litigated for every edge case once this back door exists. Future: "can a watchdog spawn use it? a one-shot summary? a fork-session?" — each one is a new policy question.

**Security**: Real concern. The whole reason `CLAUDE_CONFIG_DIR` pinning exists is to make it impossible for a Glyph-spawned claude to read another account's credential by accident. A `null` mode that uses `~/.claude/.credentials.json` is a fourth credential context (account A, account B, default account, "global") that callers have to reason about.

**Observability**: Every "global" spawn needs `log::info!("[stream spawn] route=global")` so the routing decision is auditable.

**Verdict**: Workable but should not be the default path. Acceptable only behind an explicit user opt-in (see Option E).

---

### Option E — Filter by default + Settings-gated opt-in to Option D ⭐

**Approach**: Combine.

- **Default (Option A behavior)**: Filter global-root rows from the sidebar. The vast majority of users (personas 1 + 2) get the clean default.
- **Opt-in toggle**: `glyphSettings.sidebar.showLegacyGlobalSessions = false` default. When the user flips it on, the toggle's onChange shows a one-time consent dialog:

  > **Show legacy terminal sessions?**
  >
  > Glyph found *N* claude sessions in `~/.claude/projects/` that pre-date Glyph's per-account isolation. To resume them in-app, Glyph will spawn `claude` without pinning your selected account — using `~/.claude/.credentials.json` instead.
  >
  > This is the same credential the terminal `claude` binary uses. It may not match the account you have selected in the tab.
  >
  > Recommended only if you specifically want in-app access to your pre-Glyph history.
  >
  > [Cancel] [Show legacy sessions]

  On confirm, the sidebar shows global-root rows with a small "legacy" badge. Opening one creates a tab with `accountId: null` (sentinel: NOT `__currentWindowAccountIdForNewSession`). `start_session` routes `accountId === null` to the new `glyph_claude_command_global(app)` helper.

- The save_sessions backstop (`inject_or_heal_account_id`) needs one new branch: if a session's `accountId` is explicitly `null` AND it has a `claudeSessionId`, leave it as `null`. (Distinguish "intentionally global" from "never stamped" by adding a `legacyGlobal: true` flag on the Session, set only by the legacy-open path.)

**Pros**:
- Clean default. Most users never see the toggle.
- Persona 3 gets an honest in-app path with documented tradeoffs.
- Isolation invariant preserved for everyone except users who explicitly opt in.
- One-time consent dialog satisfies rule 13 (security must be planned in, not bolted on).

**Cons**:
- More code than A alone: a Settings toggle, a consent dialog, a new spawn helper, a new save_sessions branch, a "legacy" badge in the sidebar render, the `legacyGlobal` flag plumbing.
- Two routing paths to test (account-pinned + global).
- The toggle is friction that rule 10 (lazy user) usually argues against. Justification: this isn't a feature toggle for taste, it's a security tradeoff the user must consent to.

**Security**: Acceptable. The isolation hole exists only when the user has explicitly opted in via an informed consent flow.

**Observability**: 
- `console.info('[glyph sessions claude] legacy-mode toggled', { on })` at toggle.
- `console.info('[glyph sessions claude] open legacy → fresh tab', { sessionId })` at open.
- `log::info!("[stream spawn] route=global sid=...")` at backend spawn.

**Settings audit**: New control under Settings → Sidebar (or Sessions, wherever sidebar visibility settings live today). Default OFF. Wording: "Show pre-Glyph terminal sessions (resumes without account isolation)."

---

## 6. Recommendation

**Option A unless persona 3 is real for you. Option E if it is.**

The honest answer depends on a question I can't answer for you: do you actually use pre-Glyph terminal sessions, or is `~/.claude/projects/` essentially empty / test-only on your machine? If empty, Option A is right — every line of Option E's extra code is dead weight you wrote for a persona that doesn't exist. If you have terminal history you keep going back to, Option E is right — A would feel like a regression.

I'd guess Option A. The reason: the 2026-05-25 fix exists because **you, today, hit "No conversation found" frequently across sessions that you DO use**. That suggests your active sessions are Glyph-spawned (per-account), not terminal-spawned (global). If terminal history mattered to your daily use, you'd have been complaining about its sidebar visibility long before the routing bug.

But that's a guess, not a verification. One question pins it down.

---

## 7. Open question (must answer before code)

> Run `ls ~/.claude/projects/` (or `Get-ChildItem $env:USERPROFILE/.claude/projects/`). How many sessions are there, and do you actually go back to any of them? If yes → Option E. If no/rarely → Option A.

---

## 8. Implementation sketch (assuming Option A)

If A:

- **Rust**, [src-tauri/src/lib.rs:6588-6608](src-tauri/src/lib.rs#L6588-L6608): in `all_claude_projects_roots`, skip pushing the global root entirely. Comment update to explain why.
- Alternatively, keep scanning it (so `account_id = None` rows still exist for future Option E work) but filter `account_id.is_none()` rows out of `glyph_list_*` before returning. This leaves the door open without committing.
- **Frontend**: nothing changes — `claudeNativeSessions` just contains fewer rows.
- **Backstop**: nothing changes — no session ever gets stamped with `accountId: null` because they're never surfaced.
- **Migration**: nothing — open tabs with stale `claudeSessionId` pointing at a global JSONL keep failing the same way they did before; the next "fresh open" path is just unavailable.

Reversibility: trivial. Flip the filter back on if we decide we want them visible.

## 9. Implementation sketch (if Option E)

If E:

- **Rust**:
  - Keep scanning global root (no change to `all_claude_projects_roots`).
  - New helper `glyph_claude_command_global(app) -> Command`: same shape as `glyph_claude_command_unauth`, plus `--setting-sources project,local`, but no `CLAUDE_CONFIG_DIR` pin and no `--settings <path>`. Document loudly that this bypasses account isolation.
  - In `start_session`, branch: `accountId is None && legacyGlobal == Some(true) → glyph_claude_command_global`, else current routing.
  - `[stream spawn] route=global` log on the global path.
- **TS**:
  - `Session.legacyGlobal: boolean | undefined` (default undefined; only set by the legacy-open code path).
  - `glyphSettings.sidebar.showLegacyGlobalSessions: boolean` (default false).
  - Sidebar render: when toggle is off, filter `claudeNativeSessions.filter(m => m.accountId !== null)`. When on, show all, with a `legacy` badge on `accountId === null` rows.
  - On legacy-row open / popout: `accountId: null, legacyGlobal: true` on the fresh Session.
  - `inject_or_heal_account_id` exception: if session has `legacyGlobal === true`, don't stamp `accountId`.
  - Consent dialog component, fires once on toggle ON, persists ack in `glyphSettings.sidebar.legacyAck = true`.
- **i18n**: New strings in `src/i18n/locales/{en,he}.ts` for toggle label, consent dialog title/body/buttons, legacy badge.
- **Settings page**: New control in [src/SettingsView.tsx](src/SettingsView.tsx) in the Sidebar section.

## 10. Security plan (rule 13)

- Option A: nothing new. Strictly improving.
- Option E:
  - The global routing mode reads `~/.claude/.credentials.json`. That file is owned by the OS user; Glyph doesn't write to it. We document at the consent dialog that this credential is whatever the terminal `claude` was last logged in as.
  - The consent dialog explicitly names the file path and the tradeoff. No silent opt-in. No "remember choice" longer than the toggle state itself.
  - The legacy spawn still passes `--setting-sources project,local` so workspace `.claude/settings.local.json` rules apply, and user-level settings do NOT (same as every other Glyph spawn).
  - No new secret material handled, no new network surface.

## 11. Observability plan (rule 14)

- Option A: `[glyph sessions claude] filtered global-root sessions count=N` at scan time.
- Option E: as listed in §5 Option E + §9. Every spawn logs its routing decision so a future "No conversation found" report can be diagnosed from logs alone.

## 12. Settings audit (rule 15)

- Option A: no setting. The behavior is "do the right thing automatically."
- Option E: one new toggle in Sidebar settings, default OFF. Surfaces the security tradeoff at toggle-on time. Documented in CLAUDE.md not necessary — Settings copy is the documentation.

## 13. Pricing implications (rule 8)

None. No paid service touched; this is pure local file routing.

## 14. QA plan (rule 6)

For Option A:
- Confirm no global-root rows render in sidebar after restart.
- Confirm account-tree rows still render and resume correctly.
- Confirm the `[glyph sessions claude] filtered` log fires.
- Verify a previously-open tab whose `claudeSessionId` points at a global JSONL still produces the SDK error (we didn't regress; we just stopped surfacing new ways into it). Optionally surface a one-time toast "this tab's source session is no longer accessible — start a new tab" if the resume fails AND `claudeSessionId` matches a known global ID.

For Option E:
- All of the above, plus:
- Toggle OFF → no legacy rows. Toggle ON for the first time → consent dialog fires. Confirm → rows appear with badge. Toggle OFF again → rows disappear.
- Open a legacy row → spawn logs `route=global` → claude resumes from `~/.claude/projects/`.
- Open a legacy row in a window whose tab account is A. The legacy spawn must NOT inject account A's `CLAUDE_CONFIG_DIR`. Verify via the spawn log.
- save_sessions does NOT stamp `accountId` on a session with `legacyGlobal: true`. Reload and confirm the tab still routes to global.

---

## 15. Council pass

Per rule 11, this is a non-trivial decision with security implications (per-account isolation tradeoff). Before committing to Option A vs E, a council pass would pressure-test:
- Whether Option E's consent dialog is actually informed consent or theater (Contrarian).
- Whether filtering legacy sessions silently is hostile to power users who never read release notes (Outsider).
- Whether the `legacyGlobal` flag bifurcates the Session type more than its callsites can handle cleanly (Executor).

I have NOT run the council yet on this — the alternatives in §5 are my own analysis. If you want to invoke it before picking, say so and I'll dispatch the council on the Option A vs E question with §5 + §6 as input.
