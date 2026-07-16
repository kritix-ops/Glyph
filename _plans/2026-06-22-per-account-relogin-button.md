# Per-account Re-login button

**Date:** 2026-06-22
**Status:** in flight

## Problem

When an account's credentials expire (token rotation failure, claude.ai logout from elsewhere, plan change, etc.), Glyph's spawn returns a 401 and the user has no in-app fix. The standalone `claude /login` CLI command writes to `~/.claude/.credentials.json`, but Glyph's spawn is pinned to a per-account `CLAUDE_CONFIG_DIR` at `app_local_data_dir/accounts/<uuid>/`, so the global re-login does not propagate. The only current workaround is "remove the account and re-add it" — heavier than necessary and at risk of wiping a user's per-account `settings.json` overrides if they had any.

The Rust backend already exposes `glyph_login_account(account_id, mode)` ([src-tauri/src/lib.rs:6676](src-tauri/src/lib.rs#L6676)), which targets an *existing* account's configDir. The fix is purely UI: surface a per-row "Re-login" affordance that invokes this command.

## Approach (chosen)

Add a "Re-login" button to each account row in `AccountsSection` ([src/SettingsView.tsx:5478](src/SettingsView.tsx#L5478)). Clicking it opens a small modal that picks the auth mode (Claude.ai vs Console API), pre-selecting whatever `lastKnown.authMethod` recorded last time (fallback: `claudeai`). Submitting the modal flips into the existing `LoginInFlight` state machine and invokes `glyph_login_account` against the existing accountId. The current event listeners (`glyph:auth:login:url`, `glyph:auth:login:done`) handle the URL display and success refresh without modification — they gate on `loginRef.current`, not on whether the login originated from add vs re-login.

Visual treatment: when `acct.lastKnown.loggedIn === false` (status: logged out), the Re-login button gets an amber accent so a user staring at a red 401 sees the fix immediately. Otherwise it renders identical to the neutral row chrome.

## Alternatives rejected

1. **One-click re-login with silent mode default to `claudeai`.** Faster but lies to the user when their account is actually a Console API account — they'd see a Claude.ai consent screen and be confused. The cost of one extra click is much smaller than the cost of misrouting.
2. **Hide the button when `loggedIn === true`.** Cleaner-looking but violates rule 10 (lazy user) — a user who *wants* to rotate to a different underlying claude.ai account behind the same Glyph label would have no path. Always-visible with neutral styling is more discoverable and supports legitimate account-rotation use.
3. **Inline OAuth URL in the row itself, no modal.** Saves a click but pollutes the accounts list with URL boilerplate during in-flight login. The modal pattern is the precedent for add-account; consistency wins.

## UX walkthrough (rule 10)

1. User hits a 401 in chat → cost shows `$0.0000`, error reads "Failed to authenticate".
2. User opens Settings → Accounts. Affected row's status reads "● Logged out" (amber).
3. Row buttons (left-to-right in LTR / right-to-left in Hebrew, in DOM order): `[Set default]` (if non-default), `[Re-login]` (amber tint), `[Refresh status]`, `[Edit settings.json]`, `[Remove account]`.
4. User clicks Re-login. Modal: title "Re-authenticate <label>", two-radio mode selector with the last-used method pre-selected, primary button "Sign in", secondary "Cancel".
5. User clicks Sign in. Modal closes, the existing in-flight login UI takes over (URL displayed with Copy button — same component path as add-account).
6. Browser flow completes → `glyph:auth:login:done` fires → row status flips back to "● Logged in" (green).

Edge cases handled:
- Cancel mid-flight: existing `cancelLogin` handles it (`glyph_auth_cancel_login`).
- User hits Re-login while another login is in flight: button disabled while `login !== null`.
- Account is already logged in: still allowed (legitimate use: rotate underlying account). No confirm dialog — the user typed the click, and the worst case is a no-op refresh.

## Security (rule 13)

- The mode parameter is validated server-side ([src-tauri/src/lib.rs:5120](src-tauri/src/lib.rs#L5120)) to be `"claudeai"` or `"console"` exactly — frontend bug or tamper cannot inject an arbitrary string.
- The accountId comes from the existing accounts.json list, not user input, so there is no path injection risk into the configDir resolver.
- No credential leaves the per-account `accounts/<uuid>/` directory — the per-account `CLAUDE_CONFIG_DIR` isolation is preserved by reusing `glyph_login_account`.
- No new logging of credentials, tokens, or URLs (the OAuth URL is already shown in-app — that is not new exposure).

## Observability (rule 14)

New namespaced console.info logs on the frontend, mirroring the existing add-account flow:
- `[glyph account] relogin open` — `{ id, label, currentAuthMethod }` when the modal opens.
- `[glyph account] relogin dispatch` — `{ id, mode }` when the user clicks Sign in.
- `[glyph account] relogin failed` — on the catch path with the error string.
- Backend (`glyph_login_account`) already emits `[glyph auth]` logs that cover the actual spawn — no new Rust logs needed.

## Settings (rule 15)

No new user-facing settings. The mode picker is a per-invocation choice (matches add-account precedent), not a saved preference. No defaults to expose, no toggle to add.

## Testing (rule 18)

- No frontend test framework exists in this repo (`npm test` runs lint + `tsc -b` + cargo tests). I'm flagging this as a pre-existing gap, not introducing it. A new UI button cannot have a unit test without first standing up vitest, which is out of scope for this fix.
- The Rust path (`glyph_login_account`) is already covered by Phase 0.5 multi-account tests — this PR adds zero new Rust code, so the existing suite remains green by construction.
- Manual QA (rule 6 — extreme QA pass):
  - Golden path: click Re-login on a logged-out account, complete browser flow, confirm status flips to green.
  - Edge: click Re-login on an already-logged-in account; confirm modal opens, completes, no row corruption.
  - Edge: click Re-login, then cancel the modal before submitting; confirm state returns to clean and the row is unaffected.
  - Edge: click Re-login, click Sign in, then click Cancel during the in-flight URL display; confirm `glyph_auth_cancel_login` fires and row returns to whatever its prior status was.
  - Edge: two accounts both showing logged-out; click Re-login on account A, observe the per-account login routing log line confirms the spawn used A's configDir, not B's.
  - Edge: account whose `lastKnown.authMethod` is null; confirm modal defaults to `claudeai`.
  - RTL: switch UI to Hebrew, verify button label "התחבר מחדש" and amber tint reads correctly with `dir="auto"` ancestors.
- Final pass: `npm run test` (lint + tsc + cargo).

## Files touched

- `src/SettingsView.tsx` — new state, new button, new modal.
- `src/i18n/locales/en.ts` — new keys: `accounts.reLogin`, `accounts.reLoginTitle`, `accounts.reLoginModalTitle`.
- `src/i18n/locales/he.ts` — same keys, Hebrew.

No Rust changes; no schema changes; no migrations.
