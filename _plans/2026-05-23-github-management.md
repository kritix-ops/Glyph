# GitHub management via UI (multi-account, per-session repo binding)

**Date:** 2026-05-23
**Status:** SHIPPED 2026-05-23. All seven phases (A-G) implemented in one branch. 7 unit tests passing including the token-redaction lint. Smoke test of Phases A-C boundary done by Yoav before Phase D. `gh.exe` bundled and SHA-verified. Default clone root `$HOME/glyph-workspace`. GHES support via the sign-in modal's Advanced section.

---

## Why now

Yoav asked for "smart robust GitHub management via the UI, including choosing a GitHub account and repo per session." Glyph today has no GitHub integration. The Session model already carries `workspaceCwd`, `accountId`, and `addedDirs` ([App.tsx:369](../src/App.tsx#L369)), so the surface to attach a chosen repo and account exists. What is missing is the auth layer, the picker UI in the New Session flow, the GH_TOKEN injection into the spawned `claude` child, and the workbench panels for browsing repos / PRs / issues / checks / notifications.

This plan locks the architecture and the full feature ships in one cohesive build: auth via bundled `gh`, account+repo picker in New Session, clone, GH_TOKEN injection, full read+write workbench (PRs, issues, checks, notifications), and the fine-grained PAT override path. One big PR, one consistent state architecture, one schema, no migration story between sub-versions.

## Goals

1. The user can choose a GitHub account and a repo as part of starting a new session, and Claude can operate against that repo with the user's identity for the lifetime of the session.
2. Multi-account is real: a user with personal + work + org logins switches between them without re-authenticating.
3. Inside a session, `git push` and `gh pr create` and other tool invocations Claude runs use the same account the user picked, with no extra setup.
4. A workbench surface (read + write: repos, PRs, issues, checks, reviews, notifications) is reachable from the chrome and stays in sync with the session's chosen account/repo.
5. Onboarding does not scare a new Hebrew user who downloaded Glyph as "a nicer Hebrew terminal." The GitHub path is opt-in and clearly explained, not the default.
6. Glyph never owns an OAuth App client_id, never stores GitHub OAuth tokens at rest, never builds its own Device Flow code. That responsibility lives with `gh`.

## Non-goals

- Building our own OAuth App and Device Flow client. `gh` already implements this; we delegate.
- A full alternative to github.com. Glyph wraps the agent loop; the workbench is a productivity surface on top of that, not a github.com replacement.
- GitHub Enterprise Server (GHES) custom auth code. `gh auth login --hostname <host>` handles this; we surface the option and otherwise stay out of the way.
- Issue/PR drafts authored fully inside Glyph offline. We send to the API on commit; no offline queue.
- Bundling `git`. Already assumed installed (Tauri repo has no git wrapper today; users are devs).

## Council verdict and where the original plan changed

A 5-advisor council pass on 2026-05-23 pressure-tested Yoav's initial picks (OAuth Device Flow with a baked-in Glyph client_id, full read+write workbench, GH_TOKEN injection of the account-wide token). Three things changed because the council was right and the original answers were wrong:

1. **Glyph does not ship its own OAuth App.** A client_id baked into an OSS binary is extractable in seconds and creates a phishing surface on a Glyph-branded consent screen. Worse, the rate-limit bucket would be shared across every Glyph user globally. Instead we shell out to `gh auth login`, which already does device flow, keychain storage, multi-account switching, GHES support, and token refresh. Yoav initially asked for OAuth Device Flow because he did not know `gh` already implements it; delegating is strictly better.
2. **Token scope at injection time matters more than acquisition.** The original plan injected only the user's full `repo`-scope OAuth token into Claude's child env. A prompt-injected README in a cloned repo could then weaponize that across every repo the user owns. We now ship two paths in parallel: the `gh` OAuth token path (default, with an explicit consent dialog) and a fine-grained PAT override path (user generates a fgpat on github.com scoped to one repo, pastes it into Glyph once per repo, Glyph stores it in keyring keyed by `{remote_url, account_login}` and injects *that* per session). The user picks which one is used per session.
3. **Phased v0.1/v0.2/v0.3 shipping reversed by Yoav 2026-05-23.** The council's phasing recommendation was risk-averse but Yoav has a higher risk appetite, a consistent "full v0.1" project philosophy (see [project_glyph.md](../../../Users/Yoav/.claude/projects/c--Projects-claude-terminal/memory/project_glyph.md)), and the trade-offs landed in his favor on a closer look: phasing would require an internal schema migration step between sub-versions, force a second PR's worth of state-architecture rework to retrofit the workbench, and ship a half-feature into the user's hands. The full workbench ships in one cohesive PR.

The Expansionist's "agent operations console" vision (agent-aware notification filters surfacing only Claude-touched hunks, Hebrew-RTL diff rendering, Hebrew PR templates, Linear/Sentry/Vercel as parallel panels) remains genuinely out of scope for this plan. It is upside that earns the right to be built only after the workbench has real users.

## Design choices (locked in chat 2026-05-23)

- **Scope target:** full read + write workbench. Ships in one cohesive PR.
- **Auth:** OAuth Device Flow, implemented by shelling out to `gh auth login`. Glyph never sees the client_id.
- **Accounts:** multiple stored, quick switcher. `gh` already does this; Glyph reads `gh auth status --json` and offers an account picker.
- **Binding:** session is bound to one account+repo at creation. Switching repo = new session.
- **Workbench actions:** full read + write (comment, review, approve, merge, close, rerun checks, dismiss notifications, edit, label, assign).
- **Git auth in Claude's shell:** yes, inject `GH_TOKEN` into the child env so `git push` / `gh pr create` work without separate setup.
- **Picker UX placement:** inline in New Session flow, as a secondary tab next to "Local folder" (Local folder is default-selected).
- **Token paths:** both `gh` OAuth (default) and fine-grained PAT override (per-repo, keyring-stored) ship together. User picks which one is used per session.
- **`gh` distribution:** bundled `gh.exe` under `src-tauri/binaries/`, SHA-256 verified at build time.
- **Default clone destination:** `$HOME/glyph-workspace/<owner>/<repo>`.
- **GHES support:** first-class. Hostname picker is hidden under an "Advanced" disclosure on the sign-in modal.

## Architecture

### Auth layer: `gh` is the source of truth

Glyph never stores GitHub OAuth tokens. The token store is `gh`'s keychain, which on Windows is wincred via DPAPI. Glyph reads from `gh` via three commands, all run as short non-interactive subprocesses with output piped back:

| Operation | Command | Notes |
|---|---|---|
| List accounts | `gh auth status --json hosts` | Returns `{"hosts":{"<host>":[{state,active,host,login,tokenSource,scopes,gitProtocol},...]}}`. `--json hosts` is required; bare `--json` errors. |
| Read token for account | `gh auth token --user <login>` | Non-interactive. 40-char `gho_`-prefixed token on stdout, empty stderr, no newlines. Works for non-active accounts without changing global state. We inject into Claude's env, never persist. |
| Start sign-in | `gh auth login --web --git-protocol https [--hostname <host>] [--scopes <list>]` | Launched as a child process with `Stdio::piped()`. Parse one-time code from stdout via `/! First copy your one-time code: ([A-Z0-9-]+)/`. Poll `gh auth status --json hosts` every 500ms to detect completion. |
| Refresh scopes on existing account | `gh auth refresh --user <login> --scopes <list>` | Opens browser to add scopes without full re-sign-in. Used when an account is missing a workbench-required scope (e.g., `workflow`). |
| Sign out | `gh auth logout --user <login>` | Surfaced from the Accounts settings panel. |

What Glyph persists in its own settings file ([app_local_data_dir/glyph-settings.json](../src-tauri/src/lib.rs#L1)): only the *selected* default account login per host. No tokens. No PATs.

### `gh` dependency: bundle and detect

The council's biggest unanimous gap: `gh` is not guaranteed installed on a Windows machine. Three strategies, evaluated:

| Strategy | Pro | Con | Decision |
|---|---|---|---|
| Bundle `gh.exe` inside the Tauri MSI | Always works. No first-run friction. | Adds ~15 MB to installer. Need to track upstream releases. | **Chosen.** Vendor a pinned `gh` version under `src-tauri/binaries/gh.exe`, invoke via absolute path, surface its version in About. |
| Auto-install via winget on first GitHub use | Smallest installer | Winget is missing on older Win10 builds; corporate locked-down machines refuse the install. | Fallback only. |
| Require user to install manually | Cleanest from a packaging standpoint | Falls off a cliff for the Outsider's "Hebrew user, never opened PowerShell" persona. | Rejected. |

Pinned version policy: tracked in [src-tauri/Cargo.toml](../src-tauri/Cargo.toml) commentary, bumped per [.github/workflows/](../.github/workflows/) when we cut a Glyph release. The `gh` binary is verified by SHA-256 at build time.

### Session integration

The Session model already has the slots we need ([App.tsx:369](../src/App.tsx#L369)):

```ts
interface Session {
  // existing
  workspaceCwd?: string | null
  accountId?: string
  addedDirs?: string[]
  claudeSessionId: string | null
  // new
  github?: GitHubBinding
}

type GitHubBinding = {
  host: string                    // "github.com" or GHES hostname
  accountLogin: string            // gh's username for this account
  remoteUrl: string               // canonical https URL
  repoNameWithOwner: string       // "owner/repo"
  defaultBranch: string           // captured at clone-time
  cloneDir: string                // absolute path on disk
  tokenSource: "gh-oauth" | "fine-grained-pat" // both supported; user picks at session create
}
```

Schema versioning: bump `CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION` ([App.tsx:1185](../src/App.tsx#L1185)). Sessions without `github` are unchanged.

### Claude child process: `GH_TOKEN` injection

Single-line addition at [lib.rs:4637](../src-tauri/src/lib.rs#L4637), immediately after the existing `CLAUDE_CONFIG_DIR` env line:

```rust
if let Some(binding) = session.github.as_ref() {
    let token = gh_read_token(&binding.host, &binding.account_login)?;
    cmd.env("GH_TOKEN", &token);
    log::info!("[github inject] host={} account={} repo={} token_len={}",
               binding.host, binding.account_login, binding.repo_name_with_owner, token.len());
    // Token value never logged. Length only.
}
```

The token is read at spawn time, lives in the child process env, and dies when the child dies. Glyph itself does not retain a copy after `Command::spawn()`.

### Frontend layout

Three pieces, three new files:

| Surface | New file | Mounted at |
|---|---|---|
| Repo picker inside New Session | `src/components/NewSessionGitHubTab.tsx` | New tab in the existing New Session creation flow at [App.tsx:18031](../src/App.tsx#L18031) |
| Account picker / sign-in modal | `src/components/GitHubAccountModal.tsx` | Triggered from the new tab and from Settings; follows the `KeybindingsModal` pattern at [KeybindingsModal.tsx:14](../src/KeybindingsModal.tsx#L14) |
| Workbench panel | `src/components/GitHubWorkbench.tsx` | Right sidebar slot, parallel to `RightSidebar` at [App.tsx:64](../src/App.tsx#L64). Shows tabs for PRs / Issues / Checks / Notifications, scoped to the session's bound repo. |

The 22k-line `App.tsx` stays untouched except for the three injection points (Session type, New Session tab list, sidebar slot). All state for the GitHub layer lives in a new `useGitHub` hook backed by a small React context provider so we do not grow `App.tsx`.

### Rust backend layout

| File | Purpose |
|---|---|
| `src-tauri/src/github/mod.rs` (new) | Module root |
| `src-tauri/src/github/gh_cli.rs` (new) | Thin wrappers around `gh auth status --json`, `gh auth token`, `gh auth login`, `gh auth logout`, `gh repo clone`. Hides argv shape from the rest of the code. |
| `src-tauri/src/github/api.rs` (new) | Direct REST calls via `reqwest` (already pinned at v0.12.20 in [changelog_probe.rs](../src-tauri/src/changelog_probe.rs)). One typed struct per endpoint we hit. No octocrab; revisit only if endpoint count crosses ~12. |
| `src-tauri/src/github/binary.rs` (new) | Locates the bundled `gh.exe`, falls back to PATH lookup, surfaces install-fallback errors. |

Logging namespace: `[github gh]`, `[github api]`, `[github inject]`, `[github cache]`, matching the existing convention at [lib.rs:298](../src-tauri/src/lib.rs#L298).

## Auth flow walkthrough

### First-time sign-in

1. User opens New Session, clicks the "From GitHub" tab (secondary tab; Local folder is default).
2. Tab shows: "Sign in with GitHub to clone a repo and start a session. Glyph uses the official GitHub CLI for sign-in. Your token is stored by GitHub CLI, never by Glyph."
3. User clicks "Sign in." Glyph spawns `gh auth login --git-protocol https --web`. The child process prints the one-time code and the verification URL. Glyph parses both from stdout and shows them in a modal: the code in a copy-to-clipboard pill, the URL with a "Open in browser" button.
4. The user opens the URL, enters the code, approves. `gh auth login` completes and writes the token to wincred via `gh`'s own storage.
5. Glyph polls `gh auth status --json` (every 500ms while the modal is open) until the new account appears. On detection, the modal closes and the tab shows the account in an account selector.

### Repo selection

6. With an account chosen, Glyph calls `GET /user/repos?sort=pushed&per_page=30&affiliation=owner,collaborator,organization_member` via `reqwest`, authenticated with the token from `gh auth token --user`. Result is cached in memory for the session-create lifetime.
7. The tab shows a search box + scrollable list. Client-side filter; debounced server-side search at >100 repos.
8. User picks a repo. UI asks: "Clone to which folder?" Default: `$HOME/glyph-workspace/<owner>/<repo>`. The path is shown explicitly so the user knows where files land (Outsider fix).
9. User confirms. Glyph runs `gh repo clone <owner>/<repo> <path>` as a child process, streams stderr to a progress bar.

### Session start

10. On clone completion, Glyph creates the Session object with `workspaceCwd = <clone_dir>` and `github = { ...binding }`, and proceeds through the existing session-spawn path at [lib.rs:1349](../src-tauri/src/lib.rs#L1349).
11. `claude` is spawned with `cwd = clone_dir` and `GH_TOKEN` injected into its env.

### Subsequent sign-in (multi-account add)

Identical to first-time, except `gh auth login` is run with no `--hostname` flag and the user picks "Add another account." `gh auth status` will then show two accounts, and Glyph's account picker shows both with a clear active-marker.

## UI/UX plan (Outsider fix)

The council's harshest single point was the Outsider's: an equal-weight "From GitHub" tab in New Session terrifies a new user. Concrete fixes baked into the design:

- **Local folder is the default-selected tab.** It is first in the tab list, has the active outline, and the New Session button is wired to it on open.
- **The "From GitHub" tab carries an explicit one-line subhead:** "Clone a GitHub repo to a folder you choose, then start a session in it." No power-user shorthand.
- **The sign-in screen never says "this token will be used by Claude."** Instead: "Glyph uses the official GitHub CLI (`gh`) to sign you in. Your token is stored by GitHub CLI in Windows Credential Manager. When you start a session, Glyph passes that token into the session's environment so Claude can run `git push` and open pull requests as you."
- **The clone destination is shown before the clone runs.** The user types or picks the folder. There is no hidden Glyph-managed location.
- **"You own this folder" is in the success state.** After clone: "The repo is at `C:\Users\you\glyph-workspace\owner\repo`. Deleting Glyph will not remove it."
- **The token consent dialog is shown on first session that uses GH_TOKEN injection, with a "do not show again for this account" checkbox.** Explains what scopes are in play and gives the user a chance to opt out of injection (without opting out of the repo binding).

i18n: every string above has a key in `src/i18n/locales/en.ts` and a matching key in `src/i18n/locales/he.ts`. Per the project's RTL convention ([feedback_rtl_per_line.md](C:\Users\Yoav\.claude\projects\c--Projects-claude-terminal\memory\feedback_rtl_per_line.md)), any multi-line strings use per-line `detectDir` rendering. New keys land under a `github` namespace alongside the existing `chat`, `modals`, `settings` namespaces.

## Security plan (rule 13)

| Surface | Threat | Mitigation |
|---|---|---|
| OAuth token storage | Token theft from disk | Glyph never writes the OAuth token. `gh` stores it in wincred (DPAPI-encrypted per Windows user account). |
| OAuth token in process env | Prompt-injected README runs `env` and exfils the token | Two mitigations ship together. (1) Consent dialog before the first GH_TOKEN-injecting session per account explains the scope in plain language and lets the user opt out of injection while keeping the repo binding. (2) Fine-grained PAT override: the user generates a fgpat on github.com scoped to one repo, pastes once into Settings, Glyph stores in keyring keyed by `{remote_url, account_login}` and uses *that* per session instead of the gh OAuth token. Per-repo fgpats downgrade the blast radius from "every repo the user owns" to "this one repo." User chooses per session. |
| OAuth token in logs | Accidental token leakage via console.info | Token value is NEVER logged. Only `token_len`. Static lint: a Cargo test greps the `log::` macro calls for the regex `GH_TOKEN\|gho_\|ghp_\|github_pat_` near the value, fails build if any are found. |
| Subprocess argv injection | Crafted repo name with backticks or shell metacharacters | All `gh` calls use the `std::process::Command` argv form (never a shell string). Repo names are validated against `^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$` before any `gh repo clone` call. |
| Clone destination path traversal | User input lets a malicious workspace land outside the chosen folder | Path is canonicalized via `Path::canonicalize()` after clone; if the resolved path is not a descendant of the user-chosen destination root, the session creation aborts and the folder is removed. |
| Stale token after revocation | User revokes the token on github.com, Glyph keeps using it | Before each session spawn that uses `GH_TOKEN`, do a one-shot `GET /user` validation via `gh api /user`. If 401, prompt re-auth before spawning. Cost: one extra request per session start. Acceptable. |
| Token downgraded to plaintext | `gh` falls back from wincred to a plain text file when keyring fails | At session start, check `tokenSource` field from `gh auth status --json hosts` for the bound account. If anything other than `keyring` on Windows, refuse to inject GH_TOKEN and surface "Your token is stored in plain text — fix Windows Credential Manager and re-sign-in." Verified during spike: the `tokenSource` field reliably reports `"keyring"` when storage is healthy. |
| Account missing required scope | User picks an account that lacks e.g. `workflow`, action returns 403 mid-workflow | At session start, parse `scopes` field (comma-separated string like `"gist, read:org, repo, workflow"`) against the workbench's required scope set (`repo`, `read:org`, `gist`, `workflow`, `notifications`). If any required scope missing, surface a one-click "Refresh scopes" action wrapping `gh auth refresh --user <login> --scopes <missing>`. Found during spike: one of three test accounts lacks `workflow`. |
| Phishing via Glyph-branded consent screen | If we ever ship our own OAuth App | N/A. We do not. `gh`'s consent screen is GitHub's own. |
| GHES corporate proxy | Auth flow breaks behind corporate proxy | `gh` honors `HTTPS_PROXY`. We surface this in an "Advanced" section of the sign-in modal with a "if you're behind a corporate proxy" link. |
| Token in crash dumps | `cmd.env(...)` value visible if Tauri crashes after spawn | Token is read inline, passed into `Command::env`, and the local variable is shadowed immediately after spawn. We do not attach the token to any struct that survives the spawn call. |

## Observability plan (rule 14)

Every step emits a namespaced log. Frontend uses `console.info('[github <step>]', { ... })`, backend uses `log::info!("[github <step>] ...")`. Logs never include the token value.

| Step | Frontend | Backend |
|---|---|---|
| Tab opened | `[github tab] open` | n/a |
| Sign-in started | `[github auth] sign_in_start { host }` | `[github gh] auth_login_spawn host=<h>` |
| Sign-in code parsed | `[github auth] device_code_shown` | `[github gh] device_code parsed` |
| Sign-in detected complete | `[github auth] sign_in_complete { account }` | `[github gh] auth_status_poll new_account=<l>` |
| Repo list fetched | `[github repos] list { count, durationMs }` | `[github api] get_user_repos status=<s> ms=<n>` |
| Repo selected | `[github repos] select { nameWithOwner }` | n/a |
| Clone started | `[github clone] start { path }` | `[github gh] repo_clone_spawn repo=<r> dest=<p>` |
| Clone progress | n/a (chrome reads stderr stream) | `[github gh] repo_clone_progress bytes=<n>` |
| Clone done | `[github clone] done { durationMs }` | `[github gh] repo_clone_complete exit=<c>` |
| Session created | `[github session] bind { sessionId, repo }` | `[github inject] host=<h> account=<l> repo=<r> token_len=<n>` |
| Token validation | n/a | `[github api] validate_token status=<s>` |
| Token revoked detected | `[github auth] revoked_prompt { account }` | `[github api] validate_token rejected account=<l>` |

Backend: structured fields use `?` formatter for displayables and explicit length for tokens. Mirror the convention at [lib.rs:298](../src-tauri/src/lib.rs#L298).

## Settings audit (rule 15)

A "GitHub" group is added to the Settings layer ([SettingsView.tsx:1](../src/SettingsView.tsx#L1)). Controls:

| Setting | Default | Why exposed |
|---|---|---|
| Default clone destination root | `$HOME/glyph-workspace` | Power users want a different folder; lazy users get a sane default. |
| Default account per host | (most-recently-active) | Multi-account users want consistency. |
| Show token consent dialog before each session | on first session per account | Lets paranoid users re-enable per-session consent; lets others dismiss permanently. |
| Allow `GH_TOKEN` injection | on | Some users may want a session bound to a repo for clone purposes but not want Claude to be able to push. Off = clone happens, token not injected. |
| Bundled `gh` version | (read-only display) | Diagnostic. |
| Fine-grained PAT overrides | empty | Per-repo paste of an fgpat that takes precedence over the gh OAuth token for that repo. |
| Sign out of account | (action button) | Wraps `gh auth logout --user <login>`. |
| Refresh token scopes | (action button) | Wraps `gh auth refresh --user <login> --scopes <list>`. Auto-suggested when the bound account is missing a workbench-required scope (per spike Finding 3). |
| Token storage health | (read-only display per account) | Shows `tokenSource` field from `gh auth status --json hosts`. Highlighted in red if not `keyring` on Windows (per spike Finding 2). |

Intentionally NOT exposed (and why):
- "Use a different OAuth App": we do not have one. If a user wants this level of control, they use `gh` directly.
- Workbench polling cadence: exposed as "Refresh frequency" but with sensible-default presets only (off / slow / normal), not a free-form number, to keep rate-limit budget safe.

## What ships in one PR

The full feature lands in a single cohesive merge train. Sub-step ordering inside the PR is a workflow concern, not a release concern.

**Auth layer**
- Bundled `gh.exe` under `src-tauri/binaries/gh.exe`, version-pinned, SHA-256 verified at build time.
- `src-tauri/src/github/binary.rs`: locates the bundled binary, falls back to PATH lookup, surfaces a clean error if both fail (should never trigger in shipped builds).
- `src-tauri/src/github/gh_cli.rs`: wrappers for `gh auth login`, `gh auth status --json`, `gh auth token --user`, `gh auth switch`, `gh auth logout`, `gh auth refresh`, `gh repo clone`. All argv-shaped, no shell strings.
- Sign-in modal (frontend): spawns `gh auth login`, parses the device code and verification URL from stdout, renders them with copy-to-clipboard and Open-in-browser, polls `gh auth status --json` until the new account appears.
- Accounts view in Settings: list of all known accounts (per host), active marker, sign-in / sign-out / refresh-scopes actions, GHES "Add an enterprise host" entry.

**Repo picker in New Session**
- New `src/components/NewSessionGitHubTab.tsx`, mounted as a secondary tab next to "Local folder" in the New Session flow at [App.tsx:18031](../src/App.tsx#L18031).
- Account picker at the top (defaults to the active account per `gh auth status`).
- Repo list from `GET /user/repos?sort=pushed&per_page=30&affiliation=owner,collaborator,organization_member`, paged.
- Client-side filter under 100 repos, debounced server-side search above.
- Clone destination picker with `$HOME/glyph-workspace/<owner>/<repo>` default, visible-not-hidden so the user knows where files land.
- Clone runs via `gh repo clone <owner>/<repo> <path>`, stderr streamed to a progress strip.
- Session created with `workspaceCwd = clone_dir` and `github = { ...binding }`, spawning through the existing path at [lib.rs:1349](../src-tauri/src/lib.rs#L1349).

**Token injection into Claude's child**
- Single-line addition at [lib.rs:4637](../src-tauri/src/lib.rs#L4637) immediately after the `CLAUDE_CONFIG_DIR` env line: read the per-session token via the binding's `tokenSource`, inject as `GH_TOKEN`, log length only.
- For `tokenSource === "gh-oauth"`: `gh auth token --user <login>`.
- For `tokenSource === "fine-grained-pat"`: read from keyring (service `glyph-github`, account `<host>:<account>:<remote_url>`).
- Pre-spawn token validation: `GET /user` with the token; on 401, prompt re-auth before spawning.

**Workbench panel (right sidebar)**
- New `src/components/GitHubWorkbench.tsx`, mounted parallel to `RightSidebar` at [App.tsx:64](../src/App.tsx#L64), scoped to the session's bound repo.
- Tabs: PRs, Issues, Checks, Notifications.
- State backed by a new `useGitHub` hook + React context provider so we do not grow `App.tsx`.

**PRs tab**
- List view: open / closed / merged filter, search by title/number/author, sort by updated.
- Detail view: title, body, diff, commits, conversation (comments + review threads inline), check status pills, merge controls.
- Write actions: comment, react, request changes, approve, dismiss review, merge (squash / rebase / merge commit selector), close, reopen, edit title, edit body, lock conversation.

**Issues tab**
- List view: open / closed filter, search, label/assignee filters.
- Detail view: title, body, conversation, labels, assignees, milestone, linked PRs.
- Write actions: create, comment, react, close, reopen, edit, label, assign, link-to-PR.

**Checks tab**
- Latest workflow run for the session's current branch + PR head if applicable.
- Per-job status, log preview (last 200 lines), failed-jobs Rerun button.

**Notifications inbox tab**
- `GET /notifications` poll on user-selected cadence (off / slow 5min / normal 1min).
- Mark read, mark done, unsubscribe per thread.
- Filter pills: PRs / Issues / Mentions / Reviews.

**Fine-grained PAT override flow**
- Settings → GitHub → "Per-repo tokens" table.
- Add row: pick a repo from the current account's clone history (or paste a remote URL), paste an fgpat, Glyph stores in keyring.
- Sessions started on a repo with a stored fgpat default to `tokenSource: "fine-grained-pat"`; New Session UI shows which token will be injected before the user confirms.

**Settings group: GitHub**
- See "Settings audit" section above. Lands all controls listed there.

**Locale**
- All strings under a new `github` namespace in [en.ts](../src/i18n/locales/en.ts) and [he.ts](../src/i18n/locales/he.ts).
- Multi-line strings use per-line `detectDir` rendering per the RTL convention.

**Observability**
- Every step in the "Observability plan" table lands its log lines from day one.
- Backend logs use the `[github ...]` namespace family.

**Tests**
- Rust: unit tests for `gh_cli` wrappers using a `gh` stub (`scripts/test-gh-stub.ps1` simulating the subset of subcommands we call). Mock-keyring path for fgpat storage.
- Build-time grep test: fail the build if any `log::` macro call appears within 80 chars of `GH_TOKEN`, `gho_`, `ghp_`, or `github_pat_`. Catches accidental token logging.
- Frontend: smoke test for the New Session "From GitHub" tab rendering without an active account (empty state) and with one (account picker visible).

**Out of scope for this plan (genuinely later)**
- Agent-aware notifications filter (surface only PRs where Claude-touched hunks have review comments).
- Hebrew PR templates / RTL-aware diff rendering / Hebrew commit message linting.
- Cross-repo session search.
- Session-to-PR provenance footer (signed comment block linking back to Glyph session id).
- Linear / Sentry / Vercel parallel panels.
- Octocrab. Stays as a re-evaluation if endpoint count crosses ~12; for now `reqwest` + typed structs.

## Rate-limit and polling budget

GitHub authenticated REST: 5000 req / hour / account. GraphQL: 5000 points / hour. With per-user authentication via `gh`, each Glyph user has their own bucket. No global Glyph rate-limit problem (this was a major issue in the original baked-client_id plan; the `gh` path eliminates it).

Per session start: ~3 requests (account list, repo list, token validation).

Active workbench, worst case, "Refresh frequency: normal":
- PR list + checks refresh every 60s = ~120 req/hour.
- Notifications inbox poll every 60s = ~60 req/hour.
- Issue list refresh on user action only.
- Total worst case: ~180 req/hour. Within the 5000/hr budget with 27x headroom.

"Refresh frequency: slow" = 5-min interval, ~36 req/hour. "Off" = pull-only on user action.

Background pollers are OFF by default. The first time a user opens the workbench in a session, a one-time toast surfaces the cadence picker.

## Cost implications (rule 8)

Verified 2026-05-23.

| Item | Cost | Source |
|---|---|---|
| GitHub OAuth App | $0 (we do not register one) | n/a |
| GitHub REST/GraphQL API | $0 for authenticated requests up to 5000/hr per user | docs.github.com/rest/rate-limit |
| Bundling `gh.exe` | $0 (MIT-licensed binary, github.com/cli/cli) | gh license |
| `keyring` crate (Rust) | $0 (Apache-2.0 / MIT dual) | crates.io |
| Hosted backend | $0 (we have none) | n/a |

Zero ongoing cost. The only "cost" is Yoav's maintenance time on the feature once it ships: tracking `gh` upstream releases (~monthly, low effort), handling GitHub API deprecations as they land, and shipping one consolidated PR for the feature rather than three.

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Glyph ships its own OAuth App with a baked-in client_id | Client_id extractable from OSS binary; phishing surface on Glyph-branded consent; shared rate-limit bucket; single point of revocation. Council unanimous: do not. |
| BYO Personal Access Token paste-as-only-auth | Worse UX than `gh`-based device flow; user manages scopes and rotation; no native multi-account; no GHES path. Kept as a *per-repo override* (fine-grained PAT path) but not as the default sign-in flow. |
| Inject account-wide token into Claude's env without an alternative | Council's biggest security flag: prompt-injected README pwns every repo. We ship the fine-grained PAT override from day one so users with the higher-paranoia profile have a defensible path. |
| REST + GraphQL mix from day one | Two query languages, two error-handling shapes, two cache layers, one developer. Pick REST; reach for GraphQL only when a specific dashboard view's request count actually justifies it (none in this plan do). |
| Octocrab | Adds a crate's-worth of dependency surface and a builder API to learn. `reqwest` + typed structs is less code at the endpoint counts we hit. Revisit only past ~12 distinct endpoints. |
| Repo can change mid-session | Adds state machine complexity (open editor buffers, in-flight tool calls, dirty git state, --add-dir set). Marginal UX win. If a user wants a different repo, they start a different session. |
| Phase the build (v0.1 = auth only, v0.2 = read workbench, v0.3 = write actions) | Council recommendation. Overridden by Yoav 2026-05-23: project philosophy is "full v0.1," phasing forces a mid-feature schema migration and ships a half-feature into users' hands. One cohesive PR ships better here. |
| Skip the workbench entirely (First Principles dissent) | Yoav explicitly chose the full workbench in the Q&A round. The workbench is real value over github.com because state stays scoped to the active session's repo and account. |
| "Agent operations console" pivot (Expansionist) | Real upside (agent-aware filters, session-to-PR provenance, Hebrew-RTL diff rendering) but not foundation. Genuinely deferred to a separate plan; this plan does not commit to any of it. |
| Wrap `gh` for the entire workbench (don't build native UI) | Loses the leverage of Glyph seeing both agent reasoning AND repo state in one surface. Use `gh` for auth and clone; build native UI for the workbench panes. |

## Open questions

1. **What happens to the bound repo if the user signs out of the account that owns the session?** Options: orphan the session (it keeps running, GH_TOKEN goes stale, next workbench action prompts re-auth), or hard-stop the session at sign-out. Suggest orphan with a banner. The session was already running with a token, killing it loses in-flight Claude work for no security gain.
2. **Token validation on every session start: 1 extra request, OK?** Trade-off: tighter freshness (~50ms latency on session create) vs. one fewer request per session. Suggest yes; the latency is negligible and the failure mode without validation (Claude spawns then fails on the first git push) is worse UX than catching it at create-time.
3. **fgpat paste flow only, or attempt programmatic minting?** GitHub's fgpat-create API is still in beta with org-owner gating and does not reliably mint user-owned tokens via the API. Suggest paste-only for now and revisit programmatic when the API stabilizes for user-owned tokens. The "Open in browser" button on the paste dialog deep-links to GitHub's fgpat creation page with the right scopes pre-filled.
4. **Logged-out behavior:** if `gh auth status` shows no accounts, the From-GitHub tab is reachable but the only action is "Sign in with GitHub." Suggest yes (this is the first-run path).
5. **Are we OK silently re-running `gh auth status --json` on every account-picker open?** Cheap (~50ms local subprocess). Suggest yes; it is the simplest way to stay synced with users running `gh` outside Glyph.
6. **Merge button defaults: squash or merge-commit?** Read the repo's `allow_squash_merge` / `allow_rebase_merge` / `allow_merge_commit` settings, default to the first one the repo allows in {squash, rebase, merge}, remember the user's last choice per repo.
7. **Workbench tab order:** PRs first (most common use). PRs / Issues / Checks / Notifications. Suggest yes; the alternative (Notifications first) optimizes for the wrong use case.

## Validation gate (the One Thing First) — passed 2026-05-23

Spike executed against `gh` v2.92.0 on Yoav's Windows 11 machine with three accounts already logged in. Full results in [2026-05-23-github-spike-findings.md](2026-05-23-github-spike-findings.md). Summary:

- `gh auth status --json hosts` returns parseable JSON in the expected shape.
- `gh auth token --user <login>` reads tokens cleanly on stdout (40-char `gho_`, empty stderr, no newlines) for both active and non-active accounts.
- Bundled `gh.exe` at an arbitrary path shares the system wincred and sees the same accounts.
- `gh api /user` works as the per-session token-validation endpoint.
- `gh repo list --json` returns the fields the picker needs.

Three implementation-level findings the spike surfaced (now baked into the relevant sections below): the `--json` flag requires an explicit `hosts` field name, the `tokenSource` field must be checked for non-keyring downgrades before any token injection, and accounts can have incomplete scope sets that need a one-click `gh auth refresh` fix path.

Outstanding unvalidated edges: interactive `gh auth login --web` against a clean wincred (skipped to not disturb existing auth state; will validate in a clean VM during implementation), GHES auth (no host available; lowest-risk unvalidated item).

## Approval

Confirmed with Yoav 2026-05-23:

- ✅ `gh`-delegation auth path (council recommendation accepted).
- ✅ Bundled `gh.exe` (best for users, especially Hebrew Windows users without PowerShell experience).
- ✅ Default clone destination `$HOME/glyph-workspace`.
- ✅ One-PR full workbench (council's phasing recommendation overridden per the project's "full v0.1" philosophy).
- ✅ GHES first-class with hostname picker hidden under "Advanced" on the sign-in modal.

Ready to execute once the validation gate below passes.
