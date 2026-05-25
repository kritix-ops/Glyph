# Per-tab GitHub repo pinning

**Date:** 2026-05-25
**Status:** Approved, ready to implement
**Driver:** Yoav — "I need to be able to assign each tab a github repo, too many times it keeps asking me which repo am I working on."

## Goal

Every Glyph tab knows which GitHub repo it belongs to, and so does Claude.
Neither the model in chat nor the Glyph UI should ever ask "which repo are
you working on?" when the answer is obvious from the tab's working folder
or has already been pinned by the user.

A pinned binding is:

- **Auto-detected** from the tab's `git remote get-url origin` when the
  cwd is a GitHub-backed checkout. User confirms once, never asked again
  for that folder.
- **Visible** as a small `owner/repo` chip on the tab so a mis-binding
  is obvious at a glance (this is the whole reason we reject the silent
  variant — see rejected alternatives).
- **Mutable** — right-click a tab to pin / change / unpin / open on
  github.com. Power users can swap repos without starting a new tab.
- **Surfaced to Claude** — at spawn time, one terse line is appended to
  the system prompt: *"This tab is bound to GitHub repo `owner/repo` on
  `host` (default branch `main`). Prefer this repo when GitHub tools are
  invoked unless I say otherwise."* This is the fix for the "Claude asks
  mid-conversation" half of the pain.

This is **default ON** per the laziness rule. Three Settings (rule 15)
let a power user opt out of each layer independently.

## Root cause

Two separate gaps produce the same pain.

**Gap 1 — Claude has no idea what repo the tab is on.**
`repoNameWithOwner` is stored on the `Session` (set at clone time by
[NewSessionFromGitHubModal.tsx](../src/components/NewSessionFromGitHubModal.tsx))
and is used by the workbench panel and the `GH_TOKEN` env injection at
[lib.rs:484-515](../src-tauri/src/lib.rs#L484-L515). But it is **never
injected into Claude's prompt context**. So even a tab cloned via "New
Session → From GitHub" leaves the model in the dark, and the model has
to ask. Verified: `grep` for `repoNameWithOwner` returns only UI
references and the workbench API call site — zero spawn-side usages.

**Gap 2 — Most tabs have no binding at all.**
Tabs opened from a local folder (drag-and-drop, "Open folder", etc.),
tabs from `/resume`, and split-pane children that inherit a cwd never
get a `github` binding stamped on them. The "From GitHub" clone flow is
the *only* code path that sets `session.github` today. Every other tab
type is permanently unbound unless we add a path to pin one after the
fact.

The current architecture comment in
[_plans/2026-05-23-github-management.md](2026-05-23-github-management.md)
says "switching repo = new session." That was a deliberate v1 scope
limit, not a load-bearing design constraint. The Session model already
supports per-tab metadata mutation (e.g., `accountId`, `workspaceCwd`,
`color`) and `save_sessions` persists arbitrary fields. Making the
binding mutable is cheap.

## Decision

**Option 2 from the design discussion: auto-detect + visible chip +
right-click change/unpin + system-prompt injection.**

Three independently-toggleable layers:

1. **Auto-detect** the GitHub remote from `cwd` and offer a one-time
   inline confirm when a tab has no binding.
2. **Pin/change/unpin** any tab via right-click, with a picker that
   reuses the existing repo-list logic and validates user-typed
   `owner/repo` against the GitHub API.
3. **Inject** the binding into Claude's system prompt at every spawn so
   the model knows the answer without asking.

### Rejected alternatives

**Option 1 — Silent auto-bind + always inject.**
Smallest diff, zero UI work. Rejected because a silent bind to the
wrong remote (forks, multi-remote repos, accidentally-cloned-into folders)
is a *worse* pain than the one we're fixing: the user wouldn't notice
until Claude started making PRs against the wrong repo. The visible
chip is non-negotiable.

**Option 3 — Multiple pinned repos per tab + quick-switcher palette.**
Useful for monorepo + tooling-repo workflows but not what Yoav described.
A "use one of these N repos" system prompt is *less* clear to the model
than a single binding, not more. Scope creep for a v0.1 of pinning.
Reconsider if a real multi-repo pain shows up later.

## Tab-side behavior

### Pinning UX (right-click on a tab)

The shared HTML context menu route (per memory: `openContextMenuAt` +
`ContextMenuShell` in [App.tsx](../src/App.tsx)) gets a new section at
the top:

**When the tab has no binding:**
- **Pin GitHub repo…** → opens the picker modal.

**When the tab has a binding (`session.github` is set):**
- **Open on GitHub** → `glyph_open_external(remoteUrl)`.
- **Change pinned repo…** → opens the picker pre-filled with current
  binding.
- **Unpin repo** → clears `session.github`. Asks for a single confirm
  ("Unpin `owner/repo` from this tab?") because rule 16 (clarity) — the
  user is about to lose their workbench context and the system-prompt
  hint.

Divider, then the existing tab menu items below (rename, color, close,
etc.). No reordering of existing items.

### Pinning picker — `PinGitHubRepoModal.tsx`

New small modal. **Reuses** the repo-list fetch hook from
[NewSessionFromGitHubModal.tsx](../src/components/NewSessionFromGitHubModal.tsx)
(extract `useUserRepos(accountLogin)` into a shared module
`src/hooks/useUserRepos.ts` — both files import from there). Layout:

```
┌─ Pin a GitHub repo to "<tab title>" ───────────────────┐
│                                                        │
│  Account: [yoavm7-code ▾]                              │
│                                                        │
│  ┌ Search repos… ───────────────────────────────────┐  │
│  └──────────────────────────────────────────────────┘  │
│                                                        │
│  ○ flexelent/glyph         pushed 3h ago               │
│  ● anthropics/claude-code  pushed 2d ago               │
│  ○ yoavm7-code/dotfiles    pushed 1w ago               │
│  …                                                     │
│                                                        │
│  Or paste owner/repo: [____________________________]   │
│                                                        │
│                              [Cancel]  [Pin to tab]    │
└────────────────────────────────────────────────────────┘
```

On Pin:
1. Call `glyph_github_validate_binding(host, accountLogin, repoNameWithOwner)`.
   The Rust handler hits `GET /repos/{owner}/{repo}` with the account's
   token and returns a fully populated `GitHubBinding` (default branch,
   canonical https URL, etc.).
2. Validation failure (404, 403, network) → inline error in the modal,
   no persistence. Don't close.
3. Validation success → assign to `session.github`, persist via existing
   `save_sessions`, close the modal.

The picker pre-fills `cloneDir` with the tab's current `workspaceCwd`
(it might not match the canonical clone path, but it's the closest
ground truth we have for an after-the-fact pin and the workbench reads
this field to scope file operations).

### Tab chip

Subtle text chip rendered in the tab title row when `session.github`
is set:

- Compact: a small GitHub mark icon + `owner/repo` (truncated with
  ellipsis if width-constrained, full text in hover tooltip).
- Click: opens `remoteUrl` in the system browser via
  `glyph_open_external`.
- Right-click: same items as the tab-level right-click for binding
  actions (so the chip is itself a control surface).
- Hidden when the `github.showPinnedChipInTab` setting is OFF.

Visual treatment matches the existing tab affordances (color dot,
working-dir hint) — no new visual language. Per rule 16: deliberate,
not template-y.

### Auto-detect confirm pill

When a tab is focused AND `session.github` is empty AND the
`github.autoBindFromCwd` setting is ON AND the cwd is not in the
suppress-list AND no messages have been sent yet on this tab:

1. Run `glyph_git_github_remote(cwd)`.
2. If a remote is found, render a slim non-blocking pill in the empty-
   tab body (above the composer), styled like the existing empty-state
   hints:

```
┌─────────────────────────────────────────────────────────┐
│ This folder is a checkout of GitHub repo                │
│ flexelent/glyph. Pin it to this tab?                    │
│                                                         │
│ [Pin it]   [Not now]   [Don't ask for this folder]      │
└─────────────────────────────────────────────────────────┘
```

- **Pin it** → validate → persist → pill disappears, chip appears.
- **Not now** → suppress for this tab session only (in-memory flag on
  the React side, dies on app restart).
- **Don't ask for this folder** → append the normalized absolute cwd
  to the persisted suppress-list (`github-autobind-suppressed.json`
  in app-local-data).

Why "no messages have been sent yet": a pill appearing mid-conversation
is disruptive and rule 16 (clarity) penalizes it. If the user has
already started talking to Claude in this tab, the moment to ask
silently passed — they can still pin via right-click whenever.

### Split-pane inheritance

Split-pane children (sessions with `parentTabId`) inherit the parent's
`github` binding at creation time if the child has the same cwd. One
line in the split-pane spawn helper. No new setting — this is the
obvious default and the parent already controls everything else
(account, model, color). User can unpin the child if they want.

## Backend additions (Rust)

### New module: `src-tauri/src/github/remote.rs`

Two new Tauri commands wired into [lib.rs](../src-tauri/src/lib.rs)
alongside the existing `github::commands` set:

```rust
/// Result of inspecting a working-directory git remote for a GitHub binding
/// candidate. None of the fields require network access.
#[derive(Serialize)]
pub struct DetectedGitHubRemote {
    pub host: String,                 // "github.com" or GHES host
    pub owner: String,
    pub repo: String,
    pub repo_name_with_owner: String, // "owner/repo"
    pub remote_url: String,           // canonical https URL
    pub default_branch: Option<String>, // best-effort, may be None
}

#[tauri::command]
async fn glyph_git_github_remote(
    cwd: String,
) -> Result<Option<DetectedGitHubRemote>, String> { ... }
```

Behavior:

1. Run `git -C <cwd> remote get-url origin`. If the command fails
   (no git repo, no `origin`, git not installed), return `Ok(None)` —
   never error. Errors here are normal, not exceptional.
2. Parse the URL. Accept:
   - `https://github.com/owner/repo(.git)?`
   - `https://<ghes-host>/owner/repo(.git)?` (any host that's not
     `github.com` is treated as GHES; we don't try to validate
     enterprise-ness)
   - `git@github.com:owner/repo(.git)?`
   - `ssh://git@github.com/owner/repo(.git)?`
   - `git@<ghes-host>:owner/repo(.git)?`
3. Normalize to `https://<host>/<owner>/<repo>` (no `.git`).
4. Best-effort `default_branch`: `git -C <cwd> symbolic-ref --short
   refs/remotes/origin/HEAD` → strip the `origin/` prefix. If that
   fails (common — many clones don't have origin/HEAD set), leave
   `default_branch: None`. The frontend will fall back to a sensible
   default ("main") or ask the validator API.

```rust
/// Validate a user-supplied or detected binding by calling
/// GET /repos/{owner}/{repo} with the account's gh token. Returns
/// a fully-populated GitHubBinding suitable for persisting.
#[tauri::command]
async fn glyph_github_validate_binding(
    host: String,
    account_login: String,
    repo_name_with_owner: String,
    clone_dir: String,
    token_source: String, // "gh-oauth" or "fine-grained-pat"
) -> Result<GitHubBinding, String> { ... }
```

Behavior:

1. Look up the token for `account_login` via the existing
   `github::gh_cli::token_for_account` (or the fine-grained PAT keyring
   if `token_source == "fine-grained-pat"`).
2. Call `GET https://api.github.com/repos/{owner}/{repo}` (or the GHES
   `/api/v3/` variant if `host != github.com`) using the existing
   reqwest client from `github::api`.
3. On 200: build a `GitHubBinding` with `default_branch` from the API
   response. Return it.
4. On 404: return `Err("Repository not found, or your GitHub account
   doesn't have access.")`. Frontend renders inline.
5. On 401/403: `Err("Your GitHub token doesn't have access to this
   repo. Try a different account or re-authenticate.")`.
6. Network failure: `Err("Couldn't reach GitHub. Check your
   connection.")`.

### System-prompt injection — extend the existing builder

[lib.rs:362-428](../src-tauri/src/lib.rs#L362-L428) currently assembles
`--append-system-prompt` from (a) user-memory loader output (when the
2026-05-24 plan ships) and (b) the AskUserQuestion harness nudge.

Add a third source: **github binding preamble**. When `session.github`
is `Some(_)` AND `read_glyph_bool_setting(&app,
"github.injectRepoInSystemPrompt", true)` is true, prepend:

```
# Glyph: GitHub binding

This Glyph tab is bound to GitHub repo `<owner>/<repo>` on `<host>`
(default branch `<default_branch>`). When you need to use GitHub
tools (gh CLI, GitHub MCP, etc.), prefer this repo unless I tell you
otherwise. The repo is checked out at `<clone_dir>`.
```

Notes:

- **Order:** user-memory block first (user rules win), then the
  GitHub binding block, then the harness nudge. The github block is
  short enough (~250 chars) that ordering after the user-memory
  block stays well under any reasonable size cap.
- **Token cost:** ~60 input tokens per spawn. Negligible.
- **Mirror to oneshot + fork spawns** ([lib.rs:2933](../src-tauri/src/lib.rs#L2933),
  [lib.rs:3009](../src-tauri/src/lib.rs#L3009)) using the same
  helper. A fork that doesn't know its repo is the same pain.
- The helper lives in `src-tauri/src/github/inject.rs` (already
  exists, currently only handles `GH_TOKEN`) as
  `pub fn build_system_prompt_block(session: &Value) -> Option<String>`.
  Single call site per spawn — cheap to maintain.

### Suppress-list persistence

`<app_local_data_dir>/github-autobind-suppressed.json`:

```json
{
  "version": 1,
  "paths": [
    "C:\\Projects\\some-fork-i-dont-want-pinned",
    "C:\\Users\\Yoav\\src\\experimental-clone"
  ]
}
```

Two commands:

- `glyph_github_autobind_is_suppressed(cwd: String) -> bool`
- `glyph_github_autobind_suppress(cwd: String) -> Result<(), String>`

Path comparison is done on canonicalized absolute paths, case-insensitive
on Windows (use `std::fs::canonicalize` + `to_string_lossy().to_lowercase()`
for the key, matching how Glyph compares cwds elsewhere — verify against
the existing `workspaceCwd` equality logic before merging).

No unsuppress UI in v1. The list is short, low-stakes, and the user
can edit the JSON if they ever need to. (If this becomes a real pain we
add a Settings list-editor in v2.)

## Settings layer (rule 15)

Three new keys under a new `github` namespace, defaults ON:

```jsonc
{
  "github": {
    "autoBindFromCwd": true,              // shows the confirm pill
    "injectRepoInSystemPrompt": true,     // tells Claude in the prompt
    "showPinnedChipInTab": true           // chip on the tab title
  }
}
```

Surfaced in [SettingsView.tsx](../src/SettingsView.tsx) under a new
**GitHub** section that lives between **Claude Coverage** and
**Accounts → GitHub** (which already exists for the gh-CLI account
list). New section title because these are *behavior* settings, not
account management.

New i18n strings in both [en.ts](../src/i18n/locales/en.ts) and
[he.ts](../src/i18n/locales/he.ts):

- `githubBehaviorSection.title`
- `githubBehaviorSection.autoBindFromCwd` (toggle label)
- `githubBehaviorSection.autoBindFromCwdHint`
- `githubBehaviorSection.injectRepoInSystemPrompt`
- `githubBehaviorSection.injectRepoInSystemPromptHint`
- `githubBehaviorSection.showPinnedChipInTab`
- `githubBehaviorSection.showPinnedChipInTabHint`
- `pinRepoModal.title`
- `pinRepoModal.searchPlaceholder`
- `pinRepoModal.pasteOwnerRepoLabel`
- `pinRepoModal.cancel`
- `pinRepoModal.pin`
- `pinRepoModal.errorNotFound`
- `pinRepoModal.errorForbidden`
- `pinRepoModal.errorNetwork`
- `tabMenu.pinRepo`
- `tabMenu.changeRepo`
- `tabMenu.unpinRepo`
- `tabMenu.openOnGithub`
- `tabMenu.unpinConfirm` ("Unpin `{repo}` from this tab?")
- `autoBindPill.message` ("This folder is a checkout of GitHub repo `{repo}`. Pin it to this tab?")
- `autoBindPill.pin`
- `autoBindPill.notNow`
- `autoBindPill.dontAsk`

Hebrew strings follow the existing project tone (informal,
right-bias, no English fillers) per the hebrew-content-writer skill
patterns; render per the per-line `detectDir` rule.

## Observability (rule 14)

Frontend `console.info` lines, all namespaced:

- `[github auto-bind] detect start cwd=<cwd> suppressed=<bool>` — pill flow entry
- `[github auto-bind] detect result remote=<owner/repo|null>` — what cwd told us
- `[github auto-bind] pill rendered cwd=<cwd> repo=<owner/repo>`
- `[github auto-bind] pill accepted cwd=<cwd> repo=<owner/repo>`
- `[github auto-bind] pill dismissed cwd=<cwd> kind=<not-now|dont-ask>`
- `[github pin] menu opened tabUid=<uid> hasBinding=<bool>`
- `[github pin] picker opened tabUid=<uid> mode=<new|change>`
- `[github pin] picker validate start repo=<owner/repo> account=<login>`
- `[github pin] picker validate ok repo=<owner/repo> defaultBranch=<b>`
- `[github pin] picker validate failed repo=<owner/repo> reason=<text>`
- `[github pin] applied tabUid=<uid> repo=<owner/repo> source=<picker|autobind>`
- `[github pin] unpinned tabUid=<uid> prevRepo=<owner/repo>`
- `[github chip] click tabUid=<uid> action=<open|menu>`

Backend Rust `log::info!` mirrors:

- `[github remote] detect cwd=<cwd> result=<host/owner/repo|none|error:<msg>>`
- `[github validate] repo=<owner/repo> account=<login> status=<200|404|403|net-fail>`
- `[github inject] tabUid=<uid> hasBinding=<bool> bytes=<n>` — at each spawn site
- `[github autobind-suppress] cwd=<cwd> added=<bool>`

Per rule 14: log actual values (booleans with values, not just "X
happened"), never log tokens or PII beyond cwd path strings (which the
user already sees in the UI).

## Security & safety (rule 13)

- **User-typed `owner/repo` is always validated.** No persistence
  without a successful API call. Prevents accidentally pinning a typo
  or a repo the user can't access (which would silently break the
  workbench AND mislead Claude in the system prompt).
- **Auto-detected remotes are trusted.** It's the user's own clone in
  their own filesystem — the trust boundary is already on their side
  of the line. We still validate-on-confirm before persisting.
- **No tokens in logs.** Log host + owner/repo + account login only.
- **Suppress-list canonicalization** uses `std::fs::canonicalize` to
  defeat symlink-based bypass attempts (mostly hypothetical here,
  but cheap).
- **Cross-account binding:** if the active GitHub account doesn't have
  access to the detected repo, the validate step returns 404/403 and
  the pill shows an inline error. We do **not** silently try other
  accounts — that would leak which accounts can see which repos. The
  user picks the account explicitly in the picker.
- **System-prompt injection content** is structured user-controlled
  data (owner/repo from their own clone or explicit pick). Worst case
  someone names a repo `; rm -rf /` and the model sees that literal
  string. Sanitized to printable ASCII + `/`, `-`, `_`, `.` only — the
  same character set GitHub itself enforces on repo names, so no
  legitimate value is rejected.
- **`glyph_open_external`** already exists and is safe (per Tauri's
  shell allowlist). We use it as-is.

## Testing checklist

Manual (matching project convention — no automated tests for spawn-
path features in this repo):

### Golden path
1. **From-GitHub clone tab gets the prompt injection.** Create a new
   session via "New Session → From GitHub", pick any repo. Start the
   tab. Ask Claude "what repo am I working on?". Answer names the
   correct `owner/repo` without further questions.
2. **Local-folder tab auto-detect.** `cd` into an existing
   GitHub-backed clone in a new tab (folder open, not From GitHub).
   Pill appears with the correct `owner/repo`. Click **Pin it**.
   Chip appears on the tab. Ask Claude — answer names the repo.
3. **Right-click pin from scratch.** Local-folder tab in a non-git
   folder (no pill). Right-click tab → Pin GitHub repo… → pick one.
   Chip appears. Claude knows it on the next message.
4. **Change pinned repo.** Tab with a binding. Right-click → Change
   pinned repo… → pick a different one. Chip updates. Claude's next
   message acknowledges the new repo.
5. **Unpin.** Right-click → Unpin → confirm. Chip vanishes. Claude
   asks "which repo" on the next GitHub-tool prompt (expected).

### Edge cases
6. **Non-GitHub remote.** Clone with a GitLab origin. No pill. Right-
   click → Pin GitHub repo… still works (picker, validate). No false
   positive.
7. **Multi-remote repo.** Clone with `origin` and `upstream`. Pill
   uses `origin` (documented behavior). User can change via
   right-click if they want `upstream`.
8. **Fork.** `origin` points to the user's fork. Pill shows the fork.
   User can change to the upstream. **This is the entire reason the
   pill exists** — verify the change-from-fork flow works smoothly.
9. **"Don't ask for this folder."** Click it. Restart Glyph. Open
   the same folder in a new tab. No pill. Right-click still works.
10. **Typo'd `owner/repo`.** Paste `flexelent/glpyh` (typo).
    Validation fails with the not-found message. No persistence.
11. **Token missing/expired.** Validate against an account whose token
    was revoked. Inline error. No persistence.
12. **Network down.** Disconnect, try to validate. Inline network
    error. No persistence.
13. **GHES remote.** Clone from a non-`github.com` host (mock with a
    hosts-file entry if no real GHES handy). Parser accepts it,
    validate hits the `/api/v3/` path. Skip if no test env.

### Inheritance & resume
14. **Split-pane child inherits.** Tab with binding → split-pane.
    Child has the same binding. Verify Claude in the child also
    knows.
15. **`/resume` preserves binding.** Resume a session that was
    persisted with a binding. Chip appears, Claude knows.
16. **Pre-binding session resumed.** Resume a session JSON that
    pre-dates this feature (no `github` field). Pill fires on focus
    if the cwd matches a GitHub remote.

### Settings opt-outs
17. **`github.injectRepoInSystemPrompt = false`.** Chip still
    appears, workbench still works, but Claude doesn't know the
    repo from the system prompt — it'll ask. Confirms the toggle.
18. **`github.autoBindFromCwd = false`.** Pill never appears on any
    tab. Right-click still works.
19. **`github.showPinnedChipInTab = false`.** Chip hidden, binding
    still functions invisibly.

### Logs
20. **`[github *]` lines present end-to-end** for one full
    pin-via-pill flow. Both DevTools console and Rust log.

## Out of scope

- **Multiple pinned repos per tab.** See rejected Option 3.
- **Auto-bind on creation of a from-GitHub clone tab.** It already
  has a binding from the clone flow — pill never appears (verified
  by the "binding empty" precondition).
- **Settings UI for the suppress-list.** Power users edit JSON.
- **Per-tab override of the active GitHub account separate from the
  binding.** The binding carries `accountLogin`; that *is* the
  per-tab account. No new account-per-tab concept.
- **Workbench-side pin/change UI.** The workbench already keys off
  `session.github`; once we add right-click on the tab, the
  workbench picks it up for free. A second pin entry-point inside
  the workbench is duplication.
- **Re-validating bindings on every spawn.** Validate at pin time,
  trust until unpinned. A revoked token or deleted repo will
  surface as a workbench/API error at the next operation, which is
  the right place to handle it.

## Migration

None required. Existing tabs with `session.github` already set keep
working unchanged and start receiving the system-prompt injection
automatically on the first spawn after upgrade. Existing tabs without
a binding get the auto-detect pill on next focus (one-time per cwd).

## Touched files

Rust:
- [src-tauri/src/github/mod.rs](../src-tauri/src/github/mod.rs) — add `remote` submodule
- `src-tauri/src/github/remote.rs` *(new)* — detect + validate commands
- [src-tauri/src/github/inject.rs](../src-tauri/src/github/inject.rs) — add `build_system_prompt_block`
- [src-tauri/src/github/commands.rs](../src-tauri/src/github/commands.rs) — add suppress-list commands
- [src-tauri/src/lib.rs](../src-tauri/src/lib.rs) — wire new commands, extend spawn-time prompt builder at 3 spawn sites, register handlers

TypeScript:
- [src/App.tsx](../src/App.tsx) — tab right-click items, chip render, auto-detect pill, split-pane inheritance
- [src/SettingsView.tsx](../src/SettingsView.tsx) — new GitHub-behavior section
- [src/components/PinGitHubRepoModal.tsx](../src/components/PinGitHubRepoModal.tsx) *(new)*
- [src/hooks/useUserRepos.ts](../src/hooks/useUserRepos.ts) *(new — extracted from NewSessionFromGitHubModal)*
- [src/components/NewSessionFromGitHubModal.tsx](../src/components/NewSessionFromGitHubModal.tsx) — switch to shared hook
- [src/i18n/locales/en.ts](../src/i18n/locales/en.ts), [src/i18n/locales/he.ts](../src/i18n/locales/he.ts) — new strings

Estimated diff size: ~600-900 LOC across both sides, ~12 files. One PR.

## Implementation order

1. Rust backend (`remote.rs`, `inject.rs` extension, suppress-list,
   command registration). Lands with logs. Spawn-time injection
   live but no UI surface yet — verifies the injection works on
   from-GitHub-clone tabs immediately.
2. Shared `useUserRepos` hook extraction. Pure refactor, no
   behavior change.
3. `PinGitHubRepoModal` + tab right-click items + chip. Pin from
   nothing now works end-to-end via menu.
4. Auto-detect pill + suppress-list wiring.
5. Settings section + i18n.
6. Manual QA pass against the checklist above.
