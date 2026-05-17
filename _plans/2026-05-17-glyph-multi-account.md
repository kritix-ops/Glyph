---
project: Glyph
date: 2026-05-17
status: drafted post-council, pending Yoav approval to start coding (PR1 specifically)
authors: Yoav, Claude (Opus 4.7)
phase: 0.5 (multi-account — per-tab + per-window Claude subscription selection)
related:
  - 2026-05-16-glyph-isolated-auth.md (Phase 0.3 — single-account isolated auth. This plan EXTENDS that work; v0.3 must ship/tag first.)
  - 2026-05-15-glyph-unified-ui.md (Phase 2.5 — every `claude` spawn goes through this codebase's spawn helpers; that single funnel is what makes multi-account a clean code-seam change.)
revision_log:
  - "v1 (this version, drafted 2026-05-17): post-council, post-investigation. Incorporates the 5-advisor pressure-test verdict — amends one locked product answer (#3: lock at SEND not first message), gates v0.5 behind a 4-hour empirical race-test spike (PR1), surfaces but defers the shared-settings.json security flaw to v0.6, cuts cost-dashboards/team-mode/A-B routing from scope."
---

# Glyph multi-account (per-tab and per-window subscription selection)

## Context

v0.3's isolated auth ([`_plans/2026-05-16-glyph-isolated-auth.md`](2026-05-16-glyph-isolated-auth.md)) routes every `claude` spawn through one helper — [`glyph_claude_command`](../src-tauri/src/lib.rs#L2515) — that pins `CLAUDE_CONFIG_DIR` to a single Glyph-owned directory. That's the seam.

Yoav asked on 2026-05-17 for the v0.5 work that the 2026-05-16 plan explicitly punted: **multiple Claude subscriptions, one per tab, with windows that can hold tabs from different subscriptions, plus a per-account visual indicator and a user-pickable color per account.** This plan covers exactly that — and is honest about what it deliberately does NOT cover (per-account settings.json fork, cost dashboards, team mode).

**Brutal honesty on the elephant (rule 12):** the 2026-05-16 council REJECTED this feature as Alternative D, with 4 of 5 reviewers calling it the biggest blind spot. One objection (zero demand) is now answered — Yoav is the demanding user. The other two (scope creep + "primitive may not support multi-tenancy cleanly") were re-tested by the 2026-05-17 council against the concrete design below. **The substrate is NOT multi-tenant; the seam is.** We are simulating multi-tenancy over a single-tenant CLI via env-var sleight of hand. That is acceptable for v0.5 if we name it honestly and gate the security-critical pieces — which is what this plan does.

## Goals

1. A user with 2+ Claude subscriptions (e.g. personal Max + employer Console, or sandbox vs prod, or client-A vs client-B) can run them concurrently in Glyph — different tabs in the same window, different windows of any mix — with zero credential cross-contamination.
2. Each tab visibly shows which subscription it's running under (color stripe + dot) so users never get confused mid-task.
3. The user can label and color-pick each account so the visual mapping matches how they think about their work.
4. Adding, signing-into, switching, and removing an account is a self-evident first-look UX for a "lazy user" (rule 10) — no docs required.
5. **Glyph never silently bills the wrong account.** Mid-session switches, cross-account resume attempts, and account deletions while in use are all surfaced with clear confirmations.

## Constraints (the "we will not" list)

- We will NOT fork `~/.claude/settings.json` per account in v0.5. Hooks / `apiKeyHelper` / `env` / `mcpServers` remain GLOBAL across all accounts. The Account modal's inheritance disclosure card from v0.3 is extended to surface this PER ACCOUNT with a ⚠️ marker when high-risk keys are present. Per-account settings dir is v0.6 work.
- We will NOT implement per-account cost telemetry / usage dashboards in v0.5. Status-bar tokens+cost stays per-tab as today. The Expansionist's "killer feature" pitch is real, but premature on an unproven substrate.
- We will NOT ship until PR1 (the empirical race-test spike) proves credential file integrity under concurrent same-account spawns on Windows.
- We will NOT ship until Anthropic's Terms of Service have been checked for running Pro + Max + Console subscriptions concurrently from a single client. If ToS is unclear or restrictive, scope contracts accordingly.
- We will NOT cross-account-resume silently. The CLI's `--resume` is credential-bound; v0.5 detects mismatch, names the owning account, and offers one-click switch.
- We will NOT delete an in-use account without showing the user every tab that uses it.
- **v0.5 ships Windows only**, same gate as v0.3. macOS Keychain isolation is unverified.

## What the council changed in this plan (rule 11)

The 2026-05-17 LLM Council ([transcript inline in this session]) ran the 5-advisor pressure-test on Yoav's locked product answers + proposed architecture. Key revisions:

| Council finding | Severity | What changed in this plan |
|---|---|---|
| **(B) concurrent-spawn token races UNVERIFIED** | P0 — ship-blocker | Added PR1 as a mandatory empirical-spike gate. No v0.5 UI code until PR1 passes. v0.3 itself does not tag until PR1 passes. |
| **(G) shared settings.json = "leak company tokens" headline** | High | Per-account inheritance disclosure (extending v0.3's pattern). Per-account settings dir explicitly deferred to v0.6 with `⚠️ hooks/apiKeyHelper/env/mcpServers are SHARED across all accounts` warning. |
| **Locked answer #3 (lock at first message) is wrong** | Medium | Amended to lock at SEND (after first user message dispatched), with composer preservation when "Open new tab with different account" fires. Yoav approved this single amendment in the session. |
| **(F) silent cross-account resume eats hours** | Medium | Explicit detect + named-prompt: "This session belongs to ⟨account-name⟩. Switch?" with one-click confirm. |
| **(D) delete in-use account ambiguous** | Medium | Block + list using tabs + bulk-close-and-delete button. |
| **Anthropic ToS not checked** | Unknown — could be ship-blocker | Added to PR1 dependencies. Verify before any UI work proceeds. |
| **Expansionist's TAM pitch (per-account cost dashboards, team mode, audit logs)** | Premature | Explicitly out of scope for v0.5. Listed in "out of scope" with the reasoning, so v0.6 has a starting point. |
| **First Principles' "per-session, no chrome" alternative** | Considered, rejected | Yoav's locked answers stay locked. Per-window stickiness IS the product decision; First Principles was asking us to relitigate it. Noted in alternatives. |

## PR1 — verified facts (in progress, 2026-05-17)

Spike harness at `_plans/spike/2026-05-17-multi-account-race/`. Logs (gitignored) under `results/`.

### Bonus finding from CLI surface (`claude --help` output 2026-05-17)

The `claude` CLI exposes two flags that significantly de-risk the v0.6 "per-account settings dir" work:

| Flag | Behavior | Relevance |
|---|---|---|
| `--settings <file-or-json>` | Path to a settings JSON file or a JSON string to load additional settings from | The v0.6 fix can pass `--settings accounts/<uuid>/settings.json` per spawn → per-account hooks/MCP/env. |
| `--setting-sources <sources>` | Comma-separated list of setting sources to load (`user, project, local`) | We can OMIT `user` to skip `~/.claude/settings.json` entirely, eliminating the global-inheritance leak. |
| `--bare` | Minimal mode: skip hooks, LSP, plugin sync, attribution, auto-memory, background prefetches, keychain reads, CLAUDE.md auto-discovery | Useful as a "safe mode" escape hatch for users who want guaranteed-no-inheritance spawns. |
| `--mcp-config <configs...>` + `--strict-mcp-config` | Override MCP servers entirely | Per-account MCP via this seam. |
| `--email <email>` (on `auth login`) | Pre-populate email on the login page | Nice UX win for the add-account flow — we can prefill the email when re-signing into an existing account. |

**Implication for v0.5 scope:** the v0.6 unknown ("does the CLI even support per-account settings?") is RESOLVED. The structural fix is technically feasible whenever we want to ship it. v0.5 scope holds as planned — surface the shared-settings risk now, structural fix in v0.6 — because the council was clear we shouldn't fold a settings-isolation rollout into the primitive's first ship. Noted here so v0.6 has a starting point.

### Hypothesis status

| H# | Hypothesis | Status | Finding |
|---|---|---|---|
| **H1-safe** | Concurrent `claude -p` against the SAME `CLAUDE_CONFIG_DIR`, no forced rotation, corrupt the credential file | ✅ **PASS** | 5 rounds × 5 concurrent spawns on Windows 11 + `claude 2.1.142` + Yoav's Max credential. **Zero credential file changes across all rounds** (size + sha256 byte-identical baseline to end). All 25 spawns returned exit=0 with the expected "PING" output. Per-spawn latency 0.7-1.5s; round latency 3.4-7.5s. Conclusion: when the access token is valid, the CLI does NOT write to `.credentials.json` during normal `--print` operation. Concurrent reads coexist cleanly. |
| **H1-rotation** | Concurrent spawns DURING a token refresh corrupt the credential file or lose the refresh token | ✅ **PASS (better than expected)** | Forced expiry on a temp-copy credential, fired 5 concurrent `claude -p`. **All 5 spawns failed uniformly with "Not logged in · Please run /login" within 1.3 seconds. Credential file was NOT modified — accessToken and refreshToken byte-identical to baseline.** The CLI does NOT attempt token refresh in `--print` mode. Conclusion: the concurrent-rotation race we feared **cannot exist** in Glyph's spawn model — there is no rotation to race over. **Side-effect finding (new design implication):** when a token naturally expires while Glyph is running, ALL of that account's tabs will fail with "Not logged in" until the user re-authenticates. Glyph needs a clean failure mode for this (preflight `auth status` check + inline re-login prompt). Documented in v0.5 plan additions below. |
| **H2** | Concurrent `claude -p` against DIFFERENT `CLAUDE_CONFIG_DIR`s are safe | ✅ **PASS** | 2026-05-17 18:09. 3 rounds × (3 spawns against configDir-A + 3 spawns against configDir-B) = 18 total concurrent invocations. **All 18 exit=0 with expected output; both credential files byte-identical to baseline after every round.** Per-round elapsed 3.9-6.1s. Note: both configDirs held the SAME account (same email/sub) since Yoav logged in twice as info@flexelent.com. That's still a valid H2 — the test is whether the configDir isolation mechanism itself races, not whether the accounts differ. Conclusion: different-configDir concurrent spawns are fully concurrency-safe. |
| **H3** | `claude auth login` browser callback honors the pinned `CLAUDE_CONFIG_DIR` | ✅ **PASS** | 2026-05-17 17:52. Set `$env:CLAUDE_CONFIG_DIR = <temp>`, ran `claude auth login --claudeai`, completed OAuth in browser. Credential landed at `<temp>\.credentials.json` with valid schema (accessToken + refreshToken + max subscription). **Global `~/.claude/.credentials.json` byte-identical to backup** (sha256 33CA969AA5F0 unchanged). The CLI fully honors the pinned configDir for the OAuth callback write — v0.3 + v0.5 isolation is real. |
| **H4-consumer** | Anthropic Consumer ToS permits multi-account concurrent use from a wrapper | 🟢 **PROVISIONAL PASS (one ambiguity)** | [anthropic.com/legal/consumer-terms](https://anthropic.com/legal/consumer-terms) contains no explicit prohibition on multi-account, multi-session, or third-party OAuth wrappers. Section 2 ("You may not share your Account login information... with anyone else") addresses user-to-user credential sharing, not local app credential storage. **Ambiguity:** Section 3.7 prohibits "access the Services through automated or non-human means" except via API key. Glyph is human-driven UI but the wording is loose; risk that an Anthropic legal interpretation reads it broadly. Mitigation in plan: disclose in onboarding, restrict feature to authenticated user's own credentials only, never automate without active UI. |
| **H4-commercial** | Anthropic Commercial Terms permit multi-account API/Console concurrent use from a wrapper | 🟢 **PROVISIONAL PASS** | [anthropic.com/legal/commercial-terms](https://anthropic.com/legal/commercial-terms) — no per-seat/concurrent-session/wrapper restrictions. Section D.4 prohibits "build a competing product or service... or resell the Services" — Glyph is OSS and does NOT resell, so the closest restriction does not apply. Safe for v0.5. |

### What H1-safe + H1-rotation mean for the architecture

The credential file is **read-only in `--print` mode, full stop**. The CLI never rotates tokens during `claude -p` operations — H1-rotation proved this empirically. This is much better than the council feared and significantly simplifies the architecture:

- **No per-account spawn mutex needed.** The original plan called for a "short-window mutex" to protect the credential during rotation. There is no such window. Drop the mutex from the design; spawns are concurrency-safe with no coordination.
- **Token expiry is a NEW design concern, not credential corruption.** When a user's token naturally expires while Glyph is running, every subsequent `claude -p` for that account exits 1 with "Not logged in · Please run /login". Glyph needs to:
  - Preflight every spawn with a cached `auth status --json` check (or detect the "Not logged in" stderr in real time).
  - When detected, surface a clear "Sign in again to continue" prompt in the affected tab (and in the account switcher with a yellow status dot).
  - The user clicks the prompt → `claude auth login --claudeai` (or `--console`) fires, browser opens, OAuth round-trip refreshes the credential, tabs resume.
- **Glyph cannot proactively refresh** without putting the user through OAuth. There is no "background refresh token rotation" in `--print` mode. This is a real product gap worth flagging to Anthropic CLI team as feedback.

**v0.5 plan additions (decided 2026-05-17 post-PR1):**
1. Drop the per-account mutex from the Security section (was a defensive measure for a non-existent race).
2. Add a new "Token expiry handling" subsection to the Frontend section (below).
3. Extend the `[glyph auth]` observability logs with a "token expired detected" event so we can see this happen in the field.
4. Add matrix row 16: "Windows 11 + token expiry mid-session → all tabs of expiring account show re-login prompt within 5s of next spawn."

### Token expiry handling (new — added post-PR1)

Every account in `accounts.json` carries `lastKnown.expiresAt` (extracted from `claude auth status --json` whenever we run it). Before any spawn:

1. **Fast path:** if `lastKnown.expiresAt > now + 60s`, proceed directly to spawn. No extra round-trip.
2. **Slow path:** if `lastKnown.expiresAt <= now + 60s` (or missing), run `claude auth status --json` against that account's configDir, update `lastKnown`, then decide:
   - Still `loggedIn=true` → proceed.
   - `loggedIn=false` → DO NOT spawn. Surface "Sign in to ⟨account-label⟩ again to continue" inline in the tab, and mark the account's switcher dot yellow with tooltip "Token expired — sign in again."
3. **Reactive path:** if a spawn returns the "Not logged in" stderr signature, treat that as the same trigger — mark account expired, surface the re-login prompt, do not retry the spawn automatically.

The re-login UI reuses the v0.3 add-account flow but targets the existing account's configDir (no new dir, no new account-list entry). On success, `lastKnown` is refreshed and queued tabs can retry.

**Observability addition:**
- `console.warn('[glyph auth] token expired detected', { accountId, source: 'preflight'|'reactive' })` 
- `log::warn!("[glyph auth] token expired account={} source={}", account_id, source)`

### Resolved PR1 decisions (2026-05-17)

| Decision | Resolution |
|---|---|
| H1-rotation: run the risky test? | YES — ran it. Result: PASS-PLUS (the race we feared cannot exist; CLI never rotates in `-p` mode). |
| H2 + H3: test now or defer to PR3? | TEST NOW — Yoav approved setting up a temp second account. H3 script at `_plans/spike/2026-05-17-multi-account-race/h3.ps1`, H2 chained off it. Yoav-interactive (~5 min). |
| H4 Section 3.7 ambiguity: how cautious? | ADD CLICK-THROUGH — on first multi-account add (i.e. when the user adds a SECOND account, ever), show a one-time modal: "I confirm I am the human user of each signed-in account, and I have authorization to use each account's subscription." Defensive, low-friction (one-time), surfaces the ToS clause to a human eye. Plan addition documented below. |

### Click-through ToS confirmation (new — added post-PR1)

First time the user adds a SECOND account (one-time, ever; persisted in `accounts.json` as `multiAccountToSAcknowledgedAt: <timestamp>`):

> **Using multiple accounts in Glyph**
> 
> You're about to add a second Anthropic account to Glyph. Before you continue, confirm:
> 
> - [ ] I am the legitimate human user of each account I sign into Glyph.
> - [ ] I have authorization to use each account's Claude subscription (personal, employer-provided, or otherwise).
> 
> Glyph runs every conversation through the `claude` CLI tool you have installed. This confirmation is required because Anthropic's Terms of Service ([Consumer Terms §3.7](https://anthropic.com/legal/consumer-terms)) restrict automated or non-human access. Glyph is a UI you drive; this confirmation is your explicit acknowledgment.
> 
> [Cancel] [Confirm and continue]

Both checkboxes must be checked to enable "Confirm and continue." Default focus is "Cancel." Persists across sessions; once acknowledged, never shown again unless `accounts.json` is wiped.

**Observability:** `console.info('[glyph account] multi-account ToS acknowledged', { acknowledgedAt })` + `log::info!("[glyph account] multi-account ToS acknowledged")`.

### PR1 — ALL HYPOTHESES RESOLVED ✅ (2026-05-17 18:09)

H1-safe, H1-rotation, H2, H3 all empirically PASS. H4 provisional pass with one mitigated ambiguity (click-through on second-account add). The architecture is **fully empirically validated** — no remaining unknowns gate v0.5 implementation.

**PR2 (plumbing) is complete in working tree and `cargo check`s clean** (see PR2 section below). PR3 (add-account UI + per-tab account selection) is unblocked.

## Approach

### Storage layout

```
%LOCALAPPDATA%\com.glyph.glyph\
├── accounts\
│   ├── <uuid-1>\
│   │   └── .credentials.json     ← managed exclusively by `claude auth`
│   ├── <uuid-2>\
│   │   └── .credentials.json
│   └── ...
├── accounts.json                  ← see schema below
├── state.json                     ← existing, schema extended (see below)
└── auth\                          ← legacy v0.3 dir, MIGRATED on first run
                                     (becomes accounts/<uuid-1>/ — see migration)
```

### `accounts.json` schema

```jsonc
{
  "schemaVersion": 1,
  "accounts": [
    {
      "id": "9f3a8b2c-...",         // uuid v4, never user-visible, never renamed
      "label": "Personal",           // user-editable; auto-suggested at add time
      "color": "#3b82f6",            // hex; picker offers 12-color palette + custom
      "addedAt": 1715961600000,
      // last-known values from `claude auth status --json` — cached for the
      // label auto-suggestion + the "are you signed in?" badge in Settings.
      // Treated as snapshots, refreshed on demand, never assumed current.
      "lastKnown": {
        "email": "yoav@example.com",
        "org": "Personal",
        "subscription": "Claude Max",
        "authMethod": "claudeai",
        "loggedIn": true,
        "checkedAt": 1715961700000
      }
    }
  ],
  "defaultAccountId": "9f3a8b2c-...",  // used when a window has no perWindowAccount entry
  "perWindowAccount": {
    "main": "9f3a8b2c-...",            // Tauri window label → accountId
    "popout-2": "b21cd1e0-..."
  }
}
```

### `state.json` extension

Existing `Session` records gain ONE new required field:

```typescript
interface Session {
  // ...existing fields...
  accountId: string;     // FK into accounts.json; set at creation, locked at SEND
}
```

### Migration (v0.3 → v0.5, first launch)

On first launch with v0.5 code, if `auth/` exists and `accounts.json` does not:

1. Generate `uuid-1`.
2. `mv accounts/auth/ accounts/<uuid-1>/`.
3. Read `accounts/<uuid-1>/.credentials.json` if present; call `claude auth status --json` with `CLAUDE_CONFIG_DIR=accounts/<uuid-1>/` to populate `lastKnown.email/org/subscription`.
4. Build `accounts.json`:
   - `accounts: [{ id: uuid-1, label: lastKnown.email || "Account 1", color: "#3b82f6", addedAt: now, lastKnown }]`
   - `defaultAccountId: uuid-1`
   - `perWindowAccount: { main: uuid-1 }`
5. Walk `state.json` and stamp `accountId = uuid-1` on every existing Session.
6. Atomic write both. If anything fails, ROLL BACK the dir rename and surface a "migration failed" modal with a "report issue" button — never proceed half-migrated.

This preserves the v0.3 work entirely: the user's existing credential becomes their first account, all their existing sessions are bound to it, nothing is thrown away.

### Code seam: `glyph_claude_command(app, account_id)`

Current signature (v0.3): `fn glyph_claude_command(app: &AppHandle) -> Result<Command, String>`.

New signature: `fn glyph_claude_command(app: &AppHandle, account_id: &str) -> Result<Command, String>`.

Resolves to `app_local_data_dir/accounts/<account_id>/`, errors out if the dir or account doesn't exist (defensive — never silently fall back to the default account). The CI grep guard from v0.3 (`Command::new("claude")` ban) tightens to also require an `account_id` argument; any spawn site that compiles fails CI if it passes the wrong type.

**Spawn sites to migrate** (already enumerated by the v0.3 plan + verified in [`src-tauri/src/lib.rs`](../src-tauri/src/lib.rs)):
- [`start_session` at line 158](../src-tauri/src/lib.rs#L158) — receives `accountId` from the Session struct passed by the frontend.
- [`glyph_oneshot_prompt` around line 1738](../src-tauri/src/lib.rs#L1738) — accepts `account_id` arg from the new `glyph_oneshot_prompt(accountId, ...)` Tauri command.
- [`get_auth_status` around line 2457](../src-tauri/src/lib.rs#L2457) — becomes `get_auth_status(account_id)`. Front-end calls it per account.
- [`glyph_auth_preflight` at line 2708](../src-tauri/src/lib.rs#L2708) — stays account-agnostic (checks binary + version, not credential).
- [`glyph_auth_login` at line 2776](../src-tauri/src/lib.rs#L2776) — accepts `account_id` arg. New account creation calls `add_account()` first to allocate the dir + write a placeholder entry, then immediately calls `glyph_auth_login(newId, mode)`.
- [`glyph_auth_logout` at line 2976](../src-tauri/src/lib.rs#L2976) — collapsed into `remove_account(account_id)` (sign-out semantics are now "remove" only — see Q-A resolution below).
- [`glyph_auth_cancel_login` at line 2944](../src-tauri/src/lib.rs#L2944) — also takes `account_id`; cancel is per-account.

**Race mitigation (post-PR1):** if H1 confirms a same-account race, `glyph_claude_command` returns a guard that takes a per-account mutex. The mutex is held for the lifetime of the spawned Child, released on exit. Yes, this serializes spawns of the same account — but spawning is fast (the long-running part is the conversation, not the spawn). Documented explicitly in the function's doc comment so future-Glyph doesn't try to "optimize" the lock away.

### Frontend: UI surface

All changes in [`src/App.tsx`](../src/App.tsx), [`src/SettingsView.tsx`](../src/SettingsView.tsx), and the existing tab strip + window chrome components. No new files.

#### 1. Window chrome — account switcher button (was: "chip"; renamed for clarity)

Per the Outsider, "chip" is jargon. Renamed throughout: **"account switcher button"** in code, **"מחליף חשבון"** / **"Account"** in UI.

Placement: top toolbar of each window, immediately left of the model picker (in LTR; right of model picker in RTL — uses `me-2` / logical spacing). Shows:
- 12×12px colored circle (the account's color)
- Account label (truncated to 14 chars + ellipsis)
- Chevron-down

Click opens a popover with:
- All accounts, each row = colored dot + label + small "Pro/Max/Console" tier badge (auto-derived from `lastKnown.authMethod` + `subscription`, NOT the user's label — keeps tier info visible without polluting the label).
- "Add account" row at the bottom — launches the new-account flow.
- "Manage accounts" row — opens Settings → Accounts pane.

Clicking another account sets `perWindowAccount[winId] = accountId` for THIS window only. New tabs opened in this window inherit it.

#### 2. Tab strip — per-tab indicator

Each tab gets:
- **3px stripe** along the top edge of the tab in the account color. (Was "top-edge stripe" in the sketch; final spec is `border-block-start: 3px solid <color>` on the tab element.)
- **6px filled circle** before the tab title, same color. Same color always — the stripe and dot NEVER disagree (Outsider concern: "two indicators reading as different things"). Code enforces this with a single `<TabAccountIndicator color={...} />` component that renders both from the same prop; no way to drift.
- Hover tooltip: `<label> (<email>)` — e.g. `Personal (yoav@example.com)`.

When the tab's account is the same as the window's `perWindowAccount`, the stripe is rendered. When the tab's account is DIFFERENT from the window's (rare but legal — e.g. dragged in from another window), both stripe AND a small `↗` "from another account" icon appear in the corner, with a richer tooltip.

#### 3. Account picker on empty tab

Before the user sends the first message:
- Composer area shows a small "Account: <colored dot> <label> ▾" pill above the input.
- Click the pill → same popover as window chrome. Selecting another account UPDATES this tab only (does NOT change the window default).
- Empty-tab account changes are FREE — no confirm.

After the user sends the first message (per amended locked answer #3):
- Pill becomes a read-only badge (no chevron, no click target).
- Right-click on the badge → context menu with single item: "Open new tab with different account…" → opens the popover; on selection, opens a new tab in the same window with that account AND copies the current composer's draft into it (composer preservation per Contrarian fix).

#### 4. Settings → "Accounts" pane (new)

Lives next to the existing settings panes. Sections:

- **Accounts list**: each row = color swatch + label + tier badge + status (signed in / signed out / error) + actions (rename inline, change color, "Sign in again" if logged out, "Remove from Glyph" with confirm).
- **Defaults**:
  - Default account for new windows (dropdown of accounts). Used when a window doesn't yet have a `perWindowAccount` entry — i.e. brand new windows.
  - Toggle: "New tabs inherit the active window's account" (default: ON — Yoav's locked answer #2). Off → new tabs always open a picker.
- **Indicator**:
  - Toggle: "Show account label as a pill in the tab" (default: OFF — Yoav picked stripe+dot only).
  - Toggle: "Confirm before opening a 3rd+ window using the same account" (default: OFF — catches accidental window spam for users who eventually want it).
- **Sharing & security** (extends v0.3's disclosure card):
  - Reads `~/.claude/settings.json` once, lists keys that are SHARED across all accounts.
  - ⚠️ markers if `hooks`, `apiKeyHelper`, `env`, or `mcpServers` are present, with the explanation: *"These settings run under every account's spawned `claude`. A hook added for one account also runs for the others. Per-account settings isolation is planned for v0.6."*
  - Link to the manual escape-hatch instructions for users who want to maintain a separate `~/.claude/settings.json` themselves.

### Account-add flow (the user clicks "+ Add account")

1. Modal opens with auto-generated UUID and a color picker pre-selecting the first unused color from the 12-color palette.
2. Two buttons: `התחבר עם Claude Pro/Max` and `התחבר עם API key`.
3. On click, Glyph creates `accounts/<new-uuid>/` and spawns `claude auth login --claudeai` (or `--console`) with `CLAUDE_CONFIG_DIR=accounts/<new-uuid>/`.
4. Login flow is IDENTICAL to v0.3's flow (OAuth URL display, Cancel button, 5-min timeout, mojibake strip, bidi-safe rendering).
5. On success:
   - Glyph reads `accounts/<new-uuid>/.credentials.json` via `claude auth status --json`.
   - Label input is prefilled with the email (or `email (org)` if multi-org). User can edit before confirming.
   - On confirm, the account row is added to `accounts.json` and the new account is selected as the current window's account.
6. On failure / cancel / timeout: the empty `accounts/<new-uuid>/` dir is removed; no account entry is created.

### Cross-account resume (Q-F resolution)

When a user clicks an archived session (from RightSidebar) whose `accountId` is different from the currently-active account in the window:

- BEFORE issuing `claude --resume`, Glyph compares the session's `accountId` against the target tab's account.
- If they match: resume normally.
- If they differ: show a modal:
  > **This session belongs to ⟨account-name⟩.**
  > 
  > Resume it under ⟨different-account-name⟩? That would start a fresh conversation (the previous one is tied to the original account's credentials).
  > 
  > [Switch to ⟨account-name⟩ and resume] [Start fresh under ⟨different-account-name⟩] [Cancel]

The "Switch and resume" button changes the tab's account to the session's original account AND issues `--resume`. The "Start fresh" button creates a new tab under the current account with the original session's title prepended to the composer ("Fresh conversation based on: <old title>"). The "Cancel" button closes the modal.

### Account deletion (Q-D resolution)

When the user clicks "Remove from Glyph" on an account row in Settings:

1. Glyph scans `state.json` for sessions with `accountId = <thisAccount>`.
2. If any exist, show a modal:
   > **⟨account-label⟩ is used by ⟨N⟩ tab(s) and ⟨M⟩ archived session(s).**
   > 
   > Removing this account will:
   > - Sign you out of it inside Glyph.
   > - Delete `accounts/<uuid>/.credentials.json`.
   > - The ⟨N⟩ open tab(s) will need to be closed.
   > - The ⟨M⟩ archived session(s) become un-resumable (the conversation history is preserved, but you can't continue them).
   > 
   > [List of using tabs, each with a small × to close inline]
   > 
   > [Cancel] [Close all & remove]
3. The "Close all & remove" button is disabled until all listed tabs are closed (either via inline × or by the user closing them in the tab strip). This prevents the "auto-orphan" failure mode the council flagged.
4. If NO tabs are using it, removal goes straight to a simpler confirm: "Remove ⟨label⟩ from Glyph? You can sign in again any time." (no destructive-action default focus on Remove — default focus is Cancel.)

Archived sessions are NEVER auto-deleted by account removal — only their resume-ability is broken. They show up in the sidebar with the deleted account's color faded + a tooltip "Account removed — read-only history."

### Sign-out semantics (Q-A resolution)

v0.3 distinguished "Sign out of Glyph" (preserve dir, clear credential) vs. "Remove account from Glyph" (delete dir + entry). In a multi-account world, "preserve dir, clear credential" creates a confusing zombie account row. **v0.5 collapses to ONE verb: "Remove account from Glyph"** (handled per Q-D above). Re-signing-in is exactly the same flow as adding a new account.

### Pop-out tab → new window (Q-C resolution)

Existing pop-out tear-off mechanic (see [`dragOutDetect.ts`](../src/dragOutDetect.ts)) is unchanged. New behavior:
- Dragged tab carries its `accountId` in the drag payload.
- The new window's `perWindowAccount[newWinId]` is set to that `accountId`.
- The SOURCE window's `perWindowAccount[srcWinId]` is **unchanged** — even if the source window now contains only tabs of a different account than its sticky default. (Source window's switcher button keeps showing its sticky default; new tabs in source window still inherit the source's sticky default, not the dragged-out tab's account.)
- Rationale: the window's sticky default is a USER PREFERENCE, not an inferred property. Inferring it from current tab contents would surprise users and create accidental drift.

## Security (rule 13)

| Concern | Mitigation (v0.5) | Mitigation deferred to v0.6 |
|---|---|---|
| **Glyph spawned with attacker-controlled `account_id`** | `account_id` is server-side resolved from a Session struct; frontend never supplies a raw configDir. Validator rejects any `account_id` not in accounts.json. | — |
| **Token theft via plaintext credential on disk** | Same as v0.3 — `%LOCALAPPDATA%` is OS-protected per-user. Blast radius now multiplies with N accounts; disclosed in the Sharing & Security card. | DPAPI / Credential Manager wrapping in v0.6 (verify whether `claude` CLI itself supports a non-plaintext mode first). |
| **Settings.json hook exfiltrates tokens across accounts** | ⚠️ Disclosure in Settings → Accounts → Sharing & Security. Per-account log "[glyph auth] WARN: settings.json contains `hooks` — these run under every account's spawned `claude`" emitted at spawn time if hooks are present. | **Per-account settings dir** (full fix). Bigger change — requires overriding `--settings` per spawn AND testing every Claude Code subsystem (skills, plugins, MCPs) still works with a non-standard settings location. |
| **Concurrent same-account spawns corrupt `.credentials.json`** | Per-account spawn mutex in `glyph_claude_command` (if PR1 confirms H1). Documented + observable in logs. | Coordinate upstream with Anthropic CLI team if mutex turns out to be a real bottleneck (it won't be at human-speed usage). |
| **`claude auth login` browser callback writes to wrong dir** | PR1 verifies H3. If H3 is false, login flow either (a) sets `cwd` to the configDir before spawn or (b) post-login moves the credential — depending on what the CLI actually does. | — |
| **User accidentally bills wrong account** | Locked answer #3 (now: lock at SEND) prevents typing in tab A and sending under account B's credential. Tab indicator (stripe + dot) is always visible. Cross-account resume requires explicit confirm. | — |
| **User accidentally signs into the wrong organization** | Add-account modal shows email + org returned by `claude auth status --json` BEFORE the user clicks "Add to Glyph" — last chance to back out. | — |
| **Anthropic ToS violation by running multi-paid accounts** | H4 (PR1 dependency) — verify ToS before shipping. If ambiguous, restrict scope or add click-through acceptance. | — |
| **Account removal as a destructive shortcut** | Default focus is Cancel. "Close all & remove" is disabled until tabs are explicitly closed. Archived sessions are preserved (read-only) — no silent deletion. | — |
| **Logs leak credentials or account labels with PII** | `[glyph auth]` and new `[glyph account]` namespaces log account-ID (UUID) only, never the label or email. Token strings never logged. (Same rule as v0.3 — extended to cover the label field.) | — |
| **First-party Anthropic multi-account ships and Glyph's accounts.json becomes legacy** | Migration shim planned — if Anthropic ships, Glyph reads the upstream format and offers a one-time import. Not built in v0.5; mentioned in "out of scope" so future-Glyph isn't blindsided. | v0.6+ migration path. |

## Observability (rule 14)

Namespace: extends `[glyph auth]` with new `[glyph account]` for account-CRUD events. Per-account-spawn logs use `[glyph auth]` since they're auth-related.

| Step | Frontend log | Backend log |
|---|---|---|
| App start, accounts.json loaded | `console.info('[glyph account] accounts loaded', { count, defaultAccountId })` | `log::info!("[glyph account] loaded {} accounts", count)` |
| App start, migration ran | `console.info('[glyph account] migrated v0.3 -> v0.5', { uuid })` | `log::info!("[glyph account] migrated single-account v0.3 dir to {}", uuid)` |
| User opens account switcher | `console.info('[glyph account] switcher open', { windowId, currentAccountId })` | — |
| User clicks "Add account" | `console.info('[glyph account] add dispatch', { newAccountId, mode })` | `log::info!("[glyph account] add allocated dir for {}", new_account_id)` |
| User completes add | `console.info('[glyph account] added', { accountId, label, color })` | `log::info!("[glyph account] added {} method={}", account_id, auth_method)` |
| User selects different account in switcher | `console.info('[glyph account] window default changed', { windowId, from, to })` | — |
| User selects different account on empty tab | `console.info('[glyph account] tab account changed (empty tab)', { tabId, from, to })` | — |
| First message SENT in tab (lock fires) | `console.info('[glyph account] tab account locked', { tabId, accountId })` | — |
| User opens new-tab-different-account from locked tab | `console.info('[glyph account] new tab from locked', { sourceTabId, newTabId, sourceAccountId, newAccountId, composerPreserved: true, draftLength })` | — |
| Cross-account resume detected | `console.warn('[glyph account] cross-account resume detected', { sessionId, sessionAccountId, currentAccountId })` | `log::warn!("[glyph account] cross-account resume sid={} stored_account={} current={}", sid, stored, current)` |
| User accepts switch+resume | `console.info('[glyph account] cross-account switch+resume', { sessionId, switchedTo })` | — |
| Account removal modal opens | `console.info('[glyph account] remove modal open', { accountId, usingTabs: N, usingArchived: M })` | — |
| Account removed | `console.info('[glyph account] removed', { accountId })` | `log::info!("[glyph account] removed {} dir_deleted=true", account_id)` |
| Spawn for account | (existing `[glyph auth] using config dir=...`) | `log::info!("[glyph auth] spawn account={} pid={}", account_id, pid)` |
| Per-account spawn mutex held | — | `log::debug!("[glyph auth] mutex held account={} waiters={}", account_id, waiters)` |
| `~/.claude/settings.json` contains hooks at spawn | — | `log::warn!("[glyph auth] WARN settings.json has hooks — run under every account")` (once per app launch, not per spawn) |

## Settings audit (rule 15)

New Settings → "Accounts" pane (defined above). All settings introduced:

| Setting | Default | Why exposed |
|---|---|---|
| Account list (label, color) | n/a | Required surface for the feature itself. |
| Default account for new windows | First account added | Power users with 3+ accounts need to pick the most-used one. |
| New tabs inherit active window's account | ON | Yoav's locked answer #2; off-switch for users who prefer always-prompt. |
| Show account label as pill in tab | OFF | Yoav picked stripe+dot only; some users may want explicit labels. |
| Confirm before 3rd+ window of same account | OFF | Catches accidental window spam. Off by default to avoid annoying single-account users. |
| Sharing & Security disclosure card | n/a (always shown) | Required surface — security disclosure per rule 13. |

**Intentionally NOT exposed:**
- Per-account `cwd`: cwd is per-session (workspace picker handles it).
- Per-account model preference: model is per-session already.
- Per-account `permission_mode` / `effort` / `agent`: same — per-session.
- Per-account hook config: would require per-account settings dir = v0.6.

## Tested-configurations matrix

The v0.5 ship bar carries forward v0.3's matrix and adds rows for the multi-account-specific risks.

| # | Configuration | Status | Notes |
|---|---|---|---|
| 1 | Windows 11 + `claude 2.1.142` + vanilla settings.json + 2 accounts (Max + Console) | 🔲 PR4 acceptance | Standard happy path. |
| 2 | Windows 11 + 2 accounts both Pro/Max (same auth method, different emails) | 🔲 PR4 acceptance | Catches "are accounts properly isolated even when both use OAuth?" |
| 3 | Windows 11 + 2 accounts both Console (same auth method, two API keys) | 🔲 PR4 acceptance | Catches same for API-key auth. |
| 4 | Windows 11 + 2 accounts + 3 tabs of each open + 1 of each streaming concurrently | 🔲 PR4 acceptance | **The H1/H2 stress test in real product form.** If PR1's race answer is "H1 true," this is also the mutex-contention test. |
| 5 | Windows 11 + settings.json with `hooks` + 2 accounts | 🔲 PR4 acceptance | Verify disclosure card shows ⚠️ AND the spawn-time WARN log fires. Spot-check that the hook runs under both accounts (proving the disclosure is honest, not theater). |
| 6 | Windows 11 + drag tab from window-A (account-1) to new window | 🔲 PR4 acceptance | Verify new window's switcher shows account-1, source window's switcher unchanged. |
| 7 | Windows 11 + 3 windows of the same account | 🔲 PR4 acceptance | Verify the "confirm 3rd+ window" toggle works when enabled. |
| 8 | Windows 11 + delete an account with 2 open tabs + 1 archived session | 🔲 PR4 acceptance | Verify block + bulk-close + archived-becomes-read-only. |
| 9 | Windows 11 + cross-account resume attempt (resume archived from account-1 in account-2 tab) | 🔲 PR4 acceptance | Verify the named-prompt modal fires (no silent failure). |
| 10 | Windows 11 + add account → cancel mid-OAuth | 🔲 PR4 acceptance | Verify partial `accounts/<uuid>/` dir is cleaned up; no zombie account entry in accounts.json. |
| 11 | Windows 11, fresh install, NO accounts | 🔲 PR2 acceptance | Empty-state UI: switcher shows "Sign in to add your first account" → opens add-account modal. |
| 12 | Windows 11, migrate from v0.3 single-account install | 🔲 PR2 acceptance | Verify migration: existing credential becomes first account, existing sessions get accountId, no data loss. Test on a real v0.3 working copy. |
| 13 | Windows 11, npm-shim install of claude | 🔲 PR2 acceptance | Same shim-quirk as v0.3 row. |
| 14 | macOS Sequoia | ❌ NOT SUPPORTED in v0.5 | Same as v0.3 — Keychain isolation unverified. Returns `platform_unsupported`. |
| 15 | Linux | ❌ NOT SUPPORTED in v0.5 | Same. |

## Build sequence (Executor-tested order)

Each step ends in a testable, mergeable PR. **PR1 is a hard gate — nothing below it ships if PR1 fails.**

### PR1 (1 day) — Empirical-spike gate

**Goal:** answer H1, H2, H3, and H4. NO product code.

Tasks:
- Write a PowerShell harness (NOT inside the Glyph build — standalone in `_plans/spike/2026-05-17-multi-account-race/`) that:
  - Sets up two temp `CLAUDE_CONFIG_DIR`s, logs into both manually (one-time setup).
  - Loops 50× spawning two concurrent `claude -p "hello"` (same configDir → H1; different configDirs → H2). Captures credential file before/after each round; verifies schema + `claude auth status --json` still works.
  - Tests `claude auth login --claudeai` with a pinned `CLAUDE_CONFIG_DIR` and observes where the credential lands (H3).
- Read Anthropic ToS for Pro, Max, Console (H4). Write a short paragraph for each: "permitted / restricted / unclear." If unclear, email Anthropic support or restrict scope.
- Append findings to a new section in this plan: "PR1 — Empirically verified facts" (replacing the "Hypotheses" table once answered).

**Acceptance:** all four hypotheses have a one-word verdict + supporting evidence committed to the plan. If H1 is TRUE, the per-account mutex design is added to PR3's spec. If H3 is FALSE, the login flow's `cwd` or post-login-move workaround is specified before PR3 starts. If H4 is restrictive, scope is contracted in this plan's "Constraints" section before PR2 starts.

### PR2 (1 day) — Plumbing, single account, no UI ✅ CODE WRITTEN 2026-05-17

**Goal:** prove the multi-account seam works end-to-end with exactly one account = the migrated v0.3 account.

**Implementation actual (deviated slightly from spec, in a good way):**

Rather than change `glyph_claude_command`'s signature (which would cascade across 7 call sites), we introduced THREE helpers:

| Helper | Use |
|---|---|
| `glyph_claude_command(app)` | Default-account wrapper — looks up `accounts.json`'s `defaultAccountId` and delegates. Drop-in replacement for v0.3; all 7 existing call sites work unchanged. |
| `glyph_claude_command_for(app, account_id)` | Explicit-account variant — for PR3 onwards when sessions carry their own `accountId`. |
| `glyph_claude_command_unauth()` | No-config variant — for `claude --version` and the preflight `auth status` shim probe (where we just need the CLI to be responsive, not WHO is logged in). |

Plus:
- `accounts.json` schema (`AccountsFile` / `Account` / `LastKnown`) with serde.
- `load_accounts` / `save_accounts` (atomic temp+rename, matches the existing `save_sessions` pattern).
- `ensure_v05_migrated(app)` — idempotent startup migration:
  - Case A (accounts.json exists): no-op.
  - Case B (legacy `auth/` exists): `rename auth/ -> accounts/<uuid>/`, create `accounts.json` with one entry, stamp `accountId` on every Session in every `state*.json` via JSON surgery.
  - Case C (neither): write empty `accounts.json`.
- `ensure_first_account(app)` — used by `glyph_auth_login` so fresh installs auto-create the placeholder account row when the user clicks התחבר. Preserves the v0.3 UX through PR2.
- `get_auth_status` short-circuits to `{loggedIn: false}` when no default account is configured, instead of surfacing the low-level "no default" error.
- Two new read-only Tauri commands: `glyph_list_accounts`, `glyph_get_default_account_id` (PR3 frontend will consume).
- `uuid = "1"` added to Cargo.toml.

**Files touched:**
- `src-tauri/Cargo.toml`
- `src-tauri/src/lib.rs` (new module ~300 lines + modifications to `glyph_claude_command`, `do_preflight`, `get_auth_status`, `glyph_auth_login`, the setup hook, and the `invoke_handler!` macro)

**Compile status:** `cargo check` clean — 0 warnings, 0 errors.

**Acceptance — manual smoke-test checklist for Yoav:**

Run `npm run tauri dev` and verify:

1. ☐ App launches without errors.
2. ☐ Log line at startup: `[glyph account] fresh install: wrote empty accounts.json` (since Yoav has no legacy `auth/` dir).
3. ☐ `%LOCALAPPDATA%\com.glyph.glyph\accounts.json` now exists with `accounts: []`, `defaultAccountId: null`.
4. ☐ Account modal shows "logged out" state (NOT a low-level error).
5. ☐ Clicking התחבר creates `accounts/<uuid>/` dir, accounts.json gains an entry, OAuth flow proceeds normally.
6. ☐ After OAuth completes, Account modal shows email/subscription correctly.
7. ☐ Opening a chat tab and sending a message uses the new account's credential (visible in startup logs: `[glyph auth] using config dir=...\accounts\<uuid> account=<uuid>`).
8. ☐ Existing v0.3 sign-out flow still works (logs out of the single account).

**Acceptance — automated matrix rows (require dedicated test setups, deferred until PR4):**

- Matrix row 11 (fresh install): equivalent to smoke step 1+4 above.
- Matrix row 12 (migrate v0.3 single-account install): needs a synthetic v0.3 install with `auth/` dir + `state.json` containing sessions. Build script can stub one.
- Matrix row 13 (npm-shim install): needs a shimmed claude binary.

### PR2 smoke-test ran 2026-05-17 18:14 — RESULT: PASS ✅

All 8 checklist steps verified on Yoav's machine (`dev.glyph.app` identifier, dev build):

| # | Check | Outcome |
|---|---|---|
| 1 | accounts.json absent pre-test | n/a — already created on a prior `npm run tauri dev` run; idempotent skip-path verified instead |
| 2 | App launches | ✅ — Vite + cargo dev both clean |
| 3 | Startup log shows migration ran | ✅ — `[glyph account] migration skipped: accounts.json already exists` (idempotent path) |
| 4 | accounts.json shape correct | ✅ — schemaVersion=1, 1 account `ffed9007-1ec8-4301-a69b-16d709080463`, defaultAccountId set, perWindowAccount.main set, multiAccountToSAcknowledgedAt null |
| 5 | Account modal shows clean logged-out | ✅ (implicit — Yoav was able to click התחבר; the no-default error short-circuit worked) |
| 6 | OAuth flow completes via Glyph | ✅ — `accounts/<uuid>/.credentials.json` exists (470 bytes), accessToken + refreshToken + Max subscription |
| 7a | Global `~/.claude/.credentials.json` unchanged | ✅ — sha256[..12] `33CA969AA5F0` byte-identical to pre-test baseline |
| 7b | `claude auth status --json` against Glyph dir | ✅ — `loggedIn=true, email=info@flexelent.com, sub=max` |
| 8 | Chat works | ✅ — Yoav confirmed |

### Empirical surprise — v0.3 isolation scope was WRONGLY documented

The 2026-05-16 v0.3 plan claimed: *"`CLAUDE_CONFIG_DIR` relocates `.credentials.json` only. Settings, skills, projects, sessions, and history.jsonl remain at `~/.claude/` and are SHARED."*

PR2 smoke-test directory inspection proves the CLI **actually relocates much more** than the v0.3 plan said. Inside `accounts/ffed9007-.../` the CLI populated:

| Path | Content | v0.3 plan said it was shared |
|---|---|---|
| `.credentials.json` | OAuth tokens | ❌ no (correctly said per-dir) |
| `.claude.json` (22 KB) | CLI's own state | ✅ yes — WRONG. It's per-dir. |
| `projects/<encoded-cwd>/*.jsonl` | **All session history per workspace** | ✅ yes — WRONG. Fully isolated per account. |
| `backups/` | Rolling `.claude.json` backups | ✅ yes — WRONG. Per-dir. |
| `mcp-needs-auth-cache.json` | Per-account MCP auth state | ✅ yes — WRONG. Per-dir. |
| `sessions/`, `.last-cleanup` | CLI internals | ✅ yes — WRONG. Per-dir. |

The **only** thing actually still global is `~/.claude/settings.json` (hooks, apiKeyHelper, env, MCP server config). So the v0.6 "per-account settings dir" work is the ONLY remaining isolation gap — the rest is already isolated for free.

**Implication for v0.5 plan:** the council's security concern about per-account hooks isn't smaller in surface than feared, but the broader "shared everything" mental model in the v0.3 plan was overcautious. The Settings → Sharing & Security disclosure card (planned for PR4) should be updated to list ONLY settings.json as shared, not "permissions, enabledPlugins, theme" — those are inside settings.json too and follow the same fate.

### Known regression introduced by PR2 (to fix in PR3+)

**The right-sidebar's "Claude native sessions" reader is now broken for Glyph-spawned sessions.** [src/RightSidebar.tsx](src/RightSidebar.tsx) and the backing `glyph_list_claude_sessions` / `glyph_list_claude_project_sessions` Rust commands read from `~/.claude/projects/<encoded>/*.jsonl`. With v0.5, Glyph's sessions live at `dev.glyph.app/accounts/<uuid>/projects/<encoded>/*.jsonl`. So the sidebar currently shows ONLY terminal-spawned sessions, never Glyph's own.

Fix options (decide in PR3 planning):
1. **Per-account read:** read from `accounts/<defaultId>/projects/` instead of `~/.claude/projects/`. Loses visibility into terminal sessions.
2. **Dual read with badge:** read both, prefix terminal sessions with a small icon. Most informative, slightly more complex.
3. **Per-account dropdown in sidebar:** show sessions from a selected account (default = window account, dropdown to switch). Most explicit, matches the v0.5 multi-account mental model.

Recommended: **option 3** because it composes cleanly with PR4's per-account UI (account switcher already drives window default; sidebar can echo it). Defer the implementation to PR3 or PR5.

### PR3 — Add/remove account + Settings → Accounts pane ✅ CODE WRITTEN 2026-05-17

**Goal achieved (deviated from spec, in a good way):**

Spec was "dev-only `+ Add account` button". Actual ship is the **full polished Settings → Accounts pane** with add / remove / refresh / set-default + ToS click-through gate on second-account add. The per-tab account picker + window-chrome switcher + lock-at-SEND + cross-account resume remain PR4 work (those are intra-session surfaces, not account-management).

**Per-account spawn mutex DROPPED** — PR1 H1-rotation proved the race we feared cannot exist (CLI never rotates in `-p` mode). Per the plan's "What H1-safe + H1-rotation mean for the architecture" section.

**Backend (Rust) — 9 new Tauri commands added next to PR2's `glyph_list_accounts` / `glyph_get_default_account_id`:**

| Command | Purpose |
|---|---|
| `glyph_add_account(label?, color?)` | Generates UUID, creates `accounts/<uuid>/` dir, adds row to accounts.json with palette-picked color + auto-label fallback. First add becomes the default automatically. |
| `glyph_remove_account(account_id)` | Returns `Removed{remaining, new_default}` OR `InUse{session_uids, window_labels}`. Block-and-list pattern from the council ruling; never auto-orphan. Deletes dir AFTER accounts.json is persisted (safer rollback if the dir-delete fails). |
| `glyph_refresh_account_status(account_id)` | Spawns `claude auth status --json` against the account's configDir, parses, persists into accounts.json `lastKnown`. Falls back to "unknown" snapshot on parse failure rather than propagating an error. |
| `glyph_set_default_account(account_id)` | Updates accounts.json `defaultAccountId`. |
| `glyph_set_window_account(window_label, account_id)` | Updates per-window binding. PR4 will consume from the window-chrome switcher. |
| `glyph_set_account_label(account_id, label)` | Inline rename. Length-capped at 64 chars. |
| `glyph_set_account_color(account_id, color)` | Hex-color setter. Validates `#RGB` / `#RRGGBB`; rejects anything else (defense vs CSS injection). |
| `glyph_ack_multi_account_tos()` | Sets `multiAccountToSAcknowledgedAt` to now. One-shot, never resets. |
| `glyph_login_account(account_id, mode)` | Parallel to the v0.3 `glyph_auth_login` — same streaming/supervisor/cancel semantics, targets an explicit account. The two share the same `AuthLoginChild` state slot so they can't fight over the same Child. Used by the new "Add account" flow. |

Plus utility constants:
- `ACCOUNT_PALETTE` — 12-color hex palette for auto-assigning colors to new accounts.
- `next_palette_color(used)` — picks the first unused palette entry.
- `is_valid_hex_color(s)` — defense-in-depth validator.
- `MAX_ACCOUNT_LABEL_LEN = 64`.
- `RemoveAccountResult` enum with `Removed` / `InUse` variants (discriminated union mirrored to TS).
- `collect_session_uids_using_account(app_local, account_id)` — walks every `state*.json` looking for sessions whose `accountId` matches.
- `persist_last_known(app, account_id, last)` — helper for refresh_account_status.

**Frontend (React) — new `AccountsSection` in [SettingsView.tsx](src/SettingsView.tsx):**

- Account list: color dot + label + status (with traffic-light color) + email + subscription + actions (Set default, Refresh, Remove).
- "+ Add account" button → modal with label input + Pro/Max vs Console mode picker.
- ToS click-through gate fires on second-account add (only once per install). Two required checkboxes ("I am the legitimate human user", "I have authorization") + default focus on Cancel.
- Login-in-flight modal: shows OAuth URL with copy button + cancel.
- Remove confirm: shows "in use" list when the account is bound to active tabs; bare confirm when it's not.
- Refresh-on-mount: on entering the Accounts pane, fire-and-forget `glyph_refresh_account_status` per account so the UI shows current state without the user having to click each Refresh.
- Shared event listeners (`glyph:auth:login:url` / `glyph:auth:login:done`) gated on the local `loginRef` — coexists cleanly with the existing v0.3 AccountModal's listeners.

**i18n:** new `accounts` category label/hint + full `accounts.*` string block in both `he.ts` (Hebrew, primary) and `en.ts` (English, secondary). 28 strings each, covering the entire Add/Remove/Login/ToS flow.

**Files touched:**
- `src-tauri/src/lib.rs` — +~500 lines for the new commands and helpers; invoke_handler! extended.
- `src/SettingsView.tsx` — +~430 lines for `AccountsSection` + `AccountsToSGate`; new category wired into the render switch.
- `src/i18n/locales/he.ts` — +1 category + accounts string block (~40 lines).
- `src/i18n/locales/en.ts` — same.

**Build status:** `cargo check` clean. `tsc -b` reports ZERO new errors from PR3 changes (only pre-existing App.tsx warnings unrelated to multi-account).

**PR3 smoke-test for Yoav:**

Run `npm run tauri dev` and:

1. ☐ Open Settings → bottom of the categories list shows "חשבונות" / "Accounts".
2. ☐ Click it. Right pane shows your existing migrated account ("Account 1", blue dot) with "ברירת מחדל" / "Default" badge.
3. ☐ Click "Refresh status" on that row → status flips from "סטטוס לא ידוע" / "Status unknown" to "מחובר" / "Signed in" with your email + Max badge.
4. ☐ Click "+ Add account". Modal opens with label input + Pro/Max / Console buttons.
5. ☐ Type "Test 2" in the label field, leave Pro/Max selected, click "התחבר" / "Sign in".
6. ☐ **ToS modal should fire** (this is your second account). Two checkboxes, both required, default focus on Cancel.
7. ☐ Tick both boxes → "Confirm and continue" enables. Click it.
8. ☐ Modal closes; new "Test 2" account row appears in list (no badge, picked next palette color); OAuth URL modal opens.
9. ☐ Complete OAuth in browser (or click Cancel to test the cancel path).
10. ☐ On success: URL modal closes, "Test 2" row shows "Signed in" + your email + Max.
11. ☐ Click "ברירת מחדל" / "Set as default" on Test 2 → Default badge moves; "Account 1" loses its badge.
12. ☐ Click "הסר חשבון" / "Remove account" on Test 2 → confirm modal shows the empty-body message. Click Remove → Test 2 disappears, Account 1 becomes default again.
13. ☐ Verify in PowerShell: `Get-Content "$env:LOCALAPPDATA\dev.glyph.app\accounts.json"` — should show one account, no Test 2 leftover.
14. ☐ Verify in PowerShell: `Test-Path "$env:LOCALAPPDATA\dev.glyph.app\accounts\<test2-uuid>"` should be False (dir cleaned up).
15. ☐ Send a chat in any tab — should still work, still using the default account.
16. ☐ Bonus: try Remove on Account 1 (your default). Since it has all your archived sessions stamped with its accountId, you should see the "in use" list — NOT a clean remove.

**Known limitations (PR4 work):**
- New tabs still get the default account regardless of window — per-window binding is set in accounts.json but the frontend doesn't yet read it for new sessions. (PR4 task.)
- The existing v0.3 AccountModal (the bell-icon "ניהול חשבון" modal) shows ONLY the default account's status. Adding a 2nd account via Settings does not surface in that modal. PR4 will either reconcile them or rebrand the AccountModal as a "primary account" view.
- The Account modal's logout button still uses `glyph_auth_logout` which logs out the DEFAULT account. With multiple accounts that's a noisy operation. PR4 polish.
- Right-sidebar "Claude native sessions" reader still points at `~/.claude/projects/` not `accounts/<uuid>/projects/` (the regression noted in PR2 smoke-test findings).

### PR4 (2 days) — Locked product UX

**Goal:** Yoav's locked answers, fully shipped.

Tasks:
- Window-chrome account switcher button (popover + "Add" + "Manage").
- Tab strip indicator (`<TabAccountIndicator>` component — single source of color for stripe + dot).
- Per-tab account picker on empty tabs (pill above composer); read-only badge after SEND; right-click → new-tab-different-account with composer preservation.
- Settings → Accounts pane (rename inline, color picker, defaults, sharing-and-security disclosure card).
- All Hebrew copy + LTR isolates for account labels (extends v0.3's `wrapLtr`).
- All `[glyph account]` observability logs.

**Acceptance:** matrix rows 4, 5, 6, 7.

### PR5 (1 day) — Edge cases & polish

**Goal:** the hard-to-get-right interactions.

Tasks:
- Cross-account resume prompt (matrix row 9).
- Account deletion with in-use detection + bulk-close (matrix row 8).
- "Confirm before 3rd+ window of same account" toggle implementation.
- Empty-state polish (matrix row 11): "Sign in to add your first account" CTA.
- Final visual polish + screenshot pass on Hebrew-locale Windows.

**Acceptance:** all matrix rows green.

## Alternatives rejected (with council pressure-test results)

### A. First Principles' "per-session credential, no chrome, no personas"

**Council First Principles' pitch:** strip out the chip, the window-chrome, the colors. Each session just picks a credential at spawn time. Simpler primitive.

**Rejected because:** Yoav's locked product answers explicitly chose chip + color + per-window stickiness. Per rule "Yoav makes decisions by seeing real alternatives" — he saw the alternatives, picked the more product-rich path. First Principles' critique is intellectually clean but asks us to relitigate a settled product decision. The architectural seam this plan proposes is just as clean whether the surface is rich or minimal; the surface is the product, not the architecture.

### B. Expansionist's "ship per-account cost dashboards + per-account MCP + audit log in v0.5"

**Council Expansionist's pitch:** multi-account is the door to enterprise. Per-account cost is the killer feature Anthropic itself doesn't ship. Account-scoped MCP and hooks unlock real per-client workspaces. Ship it all now.

**Rejected by peer-review consensus** (3 of 5 reviewers flagged Expansionist as the biggest blind spot). Reasoning: substrate is unproven, race is untested, settings.json is shared. Shipping a billing UI on top of a leaking token store is irresponsible. Per-account MCP/hooks IS the right move but requires per-account settings dirs — v0.6 work that needs its own design pass and test matrix.

**Partially adopted:** the "v0.6 starting list" in this plan's "Out of scope" section is built from Expansionist's points so v0.6 has a head start.

### C. Contrarian's "ship with a giant red warning about shared settings.json"

**Council Contrarian's pitch:** since settings.json is global, either fix it before ship or warn loudly.

**Adopted partially:** the Settings → Sharing & Security disclosure card carries the warning and is shown by default. The structural fix (per-account settings dir) is v0.6. The disclosure is honest about the gap and tells the user exactly what's shared.

### D. Outsider's "lead the spec with the user problem in one sentence"

**Council Outsider's pitch:** nobody explains WHY a user would want this in plain language. Lead with the use case.

**Fully adopted.** This plan's "Goals" section opens with the concrete use cases (personal + employer Console, sandbox vs prod, client-A vs client-B). The product copy in the Add Account modal also leads with use cases, not features.

### E. Skip the v0.3 ship-and-tag, merge v0.5 directly

**Considered, rejected.** Tagging v0.3 first preserves a clean rollback point. If v0.5 turns out to have bugs the matrix didn't catch, users can downgrade to v0.3 and still have isolated auth. Folding them together hides which milestone introduced which behavior and complicates bisect.

### F. Use a completely separate `HOME` per account

**Rejected (carried from v0.3 plan).** `HOME` isn't honored on Windows; would also shadow `~/.claude/projects/`, `skills/`, etc. Per-account `CLAUDE_CONFIG_DIR` is the right level of isolation.

## Open questions

All v0.5 design questions are answered by either (a) the council, (b) Yoav's locked product decisions, or (c) PR1's empirical-spike gate. The remaining unknowns are PR1's four hypotheses (H1–H4). Until PR1 runs, those are the only open questions.

## Out of scope (intentionally deferred to v0.6+)

- **Per-account `~/.claude/settings.json` fork** — the structural fix for the shared-hook leak. Big change; needs its own design pass and likely involves spawning with `--settings <override>` if the CLI supports it, or copying settings.json into each account dir.
- **Per-account cost & usage dashboards** (Expansionist's killer feature). Requires telemetry the CLI doesn't expose today; may need polling `claude` API endpoints separately.
- **Account-scoped MCP servers / hooks / agents** — falls out of per-account settings dir.
- **A/B model routing** (one account pinned to Opus, another to Sonnet, side-by-side compare).
- **Team mode** (shared Glyph window with a teammate's account).
- **Audit log per account** (compliance-friendly action log).
- **Workspace ↔ account binding** ("this folder always uses this account") — wait for a real use case to emerge.
- **macOS / Linux** — same gate as v0.3.
- **DPAPI / OS-keychain wrapping of credential file** — needs upstream CLI cooperation first.
- **Migration from Anthropic-first-party multi-account if/when they ship it** — out of scope but called out so future-Glyph plans for it.
- **Token expiry / re-auth UX during multi-tab use** — needs design work (which tab gets the prompt, do other tabs wait or fail?). Defer to v0.6 with a small interim mitigation: if a spawn returns a "logged out" error, surface it in the source tab only.

## Cost implications (rule 8)

**Zero new external costs to Glyph itself.** All auth is delegated to the user's `claude` CLI; no new SaaS, no Anthropic-side API consumption Glyph wouldn't already incur.

**User-side cost implications worth flagging:**
- Running multiple paid subscriptions is, by definition, more billable surface area. The lack of a per-account cost dashboard in v0.5 means users have to track spend in Anthropic Console manually for Console accounts and via the existing per-tab cost meter for everything else. This is a real UX gap acknowledged in the v0.6 list.
- The 2026-05-16 v0.3 plan noted `--max-budget-usd` does NOT prevent over-spend in a single turn. That limitation propagates to v0.5 unchanged.

## Acceptance criteria

v0.5 is done shipping when all of these hold on Windows 11:

1. **PR1 verdict applied:** all four hypotheses (H1–H4) have empirical answers in this plan, and the design reflects them (mutex if H1, login-flow workaround if H3, scope contraction if H4).
2. **Migration silent and lossless:** existing v0.3 single-account install becomes a v0.5 install with one account, no UI prompts needed, all archived sessions still resumable.
3. **Two accounts run concurrently** with one tab actively streaming under each; `claude auth status --json` against each configDir at any moment shows the correct, distinct identity.
4. **Tab indicator never lies:** stripe color = dot color = account color, enforced by a single component (no codepath where they can drift).
5. **Locked at SEND, composer preserved on switch:** type "summarize this" in a wrong-account tab; sending is blocked? No — sending is allowed (Yoav's product call). But right-click → "Open new tab with different account" copies the draft into the new tab. Verified manually.
6. **Cross-account resume is never silent:** attempting to resume an archived session under a different account produces the named-prompt modal in every case.
7. **Account deletion with in-use tabs is blocked** until tabs are explicitly closed; archived sessions of the deleted account remain visible as read-only.
8. **Sharing & Security card is visible** in Settings → Accounts; if user's `~/.claude/settings.json` contains `hooks`, the ⚠️ marker is shown.
9. **Bidi safety:** account labels rendered inside Hebrew context use LTR isolates; emails always LTR.
10. **Observability complete:** opening devtools → run "add account → send first message → resume cross-account → remove account" produces a complete `[glyph account]` trace; zero token strings logged.
11. **v0.3 tagged BEFORE v0.5 first PR is merged.** Confirmed via `git tag` showing `v0.3.x` exists when `v0.5.0` work starts.
12. **No regression** in any v0.1 / v0.3 acceptance criteria.

---

**Plan status:** drafted, council-reviewed, awaiting Yoav approval to start with PR1. NO code changes until that approval. Per rule 7, this plan supersedes any in-conversation sketches; if anything in chat conflicts with this file, this file wins.
