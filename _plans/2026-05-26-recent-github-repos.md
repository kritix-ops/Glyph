# Recent GitHub repos — quick-pick from the context menu

**Date:** 2026-05-26
**Status:** Planned. Awaiting Yoav's go-ahead before execution.
**Builds on:** [2026-05-23-github-management.md](2026-05-23-github-management.md), [2026-05-25-per-tab-github-repo-pin.md](2026-05-25-per-tab-github-repo-pin.md)

---

## Why now

Yoav screen-shotted the per-session context menu showing `הצמד מאגר GitHub...` and asked for a feature that "remembers the last 5 GitHub repos that were used and lets me choose them quickly." Today the Pin flow ([PinGitHubRepoModal.tsx](../src/components/PinGitHubRepoModal.tsx)) starts blank on every open: account picker, then repo list or paste — three clicks plus typing to bind a tab to a repo you just bound yesterday. For users who cycle the same two or three repos (Yoav being the canonical case), the modal is friction.

This plan adds a Most-Recently-Used (MRU) store of GitHub repos and surfaces the top five inline in the per-session context menu. Two clicks total from cursor to bound tab.

## Goals

1. After binding a repo to any tab (via Pin or via New Session → From GitHub), that repo appears in the tab context menu the next time the user right-clicks any tab.
2. Up to five recents render directly in the per-session context menu as `📌 owner/repo` rows, above the existing Pin / Change / Unpin items.
3. Clicking a recent chip applies the binding in one click, with the same validation guarantees as the full modal.
4. A multi-account user (personal + work + org) sees their most relevant repos first — active-account entries float to the top of the list.
5. Stale recents fail loud, not silent: if a chip's repo no longer matches the current tab folder, the user sees a clear error toast explaining why, never a wrong binding.
6. The feature can be turned off from Settings, and the list can be cleared, without leaving the app.

## Non-goals

- A recents store for *anything other* than GitHub repos. Recent files, recent prompts, recent commands — different surfaces, different lifecycles, not in scope.
- A submenu / cascade in the context menu. `ContextMenuShell` ([App.tsx:11025](../src/App.tsx#L11025)) has no submenu variant; building one is a separate refactor (option C in the alignment chat, deferred).
- Cross-device sync of recents. Local-only, lives in `glyph-settings.json`.
- Auto-cloning a recent repo into the current tab folder. If the cwd doesn't match a recent, we error — we don't silently `gh repo clone` over the user's workspace.
- Recents for tabs that were never Pin/New-Session bound (no on-disk clone the recent can apply to in a meaningful way).

## Design decisions (locked in chat 2026-05-26)

After three pre-design questions Yoav answered with the recommended defaults:

| Decision | Choice | Rationale |
|---|---|---|
| Account scope | Mixed — single global store, active-account entries float to top | Lazy-user friendly (rule 10): you always see your most-recent things first, but cross-account discoverability is preserved when active-account has fewer than 5 recents. |
| Write sources | Both Pin and New Session → From GitHub | If you just cloned a repo to start a session, that repo absolutely belongs in your MRU. Pin-only would silently miss the most common entry path. |
| Stale clone path | Validate then apply — check cwd remote at click time, error toast on mismatch | Safest middle ground. Disabling the chip hides useful UI; auto-cloning overwrites the workspace. Validation lives where the existing trust path already runs. |
| UX shape | Inline rows in the context menu, not a submenu | Two clicks total from cursor to bound. Submenu cascade is cleaner but requires a `ContextMenuShell` refactor that doubles scope. |

## Architecture

### Data model

A single new top-level array in `glyph-settings.json`:

```ts
interface RecentGithubRepo {
  host: string                    // "github.com" or GHES hostname
  accountLogin: string            // gh username at time of last use
  nameWithOwner: string           // "owner/repo"
  remoteUrl: string               // canonical https URL (what we validate cwd against)
  defaultBranch: string           // captured for GitHubBinding parity
  lastCloneDir: string            // last on-disk path; tooltip + diagnostics only
  lastUsedAt: number              // unix ms; sort key inside each account bucket
  tokenSource: 'gh-oauth' | 'fine-grained-pat'
}

// In GlyphSettings:
recentGithubRepos: RecentGithubRepo[]   // cap: 10 stored, 5 displayed
```

**Why 10 stored vs 5 displayed:** "Mixed" scoping floats active-account entries to the top. A user with two accounts (personal + work) needs a few entries from each in storage so that when they switch the active gh account, the menu has material to draw from. Five each is enough.

**Identity key:** `(host, accountLogin, nameWithOwner)`. A second use of the same repo updates `lastUsedAt` + `lastCloneDir` in place; never pushes a duplicate row.

**Schema migration:** bump `CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION` in [App.tsx:1185](../src/App.tsx#L1185). The settings loader is tolerant of unknown fields, so older Glyph builds reading a newer file just ignore the array. Newer builds reading an older file initialize `recentGithubRepos = []`.

### Ranking algorithm

Given the currently-active gh account login `A`:

1. Take all entries; partition into `active` (where `entry.accountLogin === A`) and `other`.
2. Sort each partition by `lastUsedAt` descending.
3. Concatenate `[...active, ...other]` and take the first 5.

This is the literal definition of "active floats to top." Simple to explain, simple to debug. Active is determined by reading `gh auth status --json hosts` and finding the entry with `active: true`. If no account is active (signed out everywhere), the menu falls back to plain `lastUsedAt` sort across all entries.

### Where writes happen

A single helper in a new file `src/hooks/useRecentGithubRepos.ts`:

```ts
export interface RecordUsageArgs {
  binding: GitHubBinding
  cloneDir: string
  source: 'pin' | 'newsession'
}

export function recordGithubRepoUsage(args: RecordUsageArgs): void
export function getRecentGithubRepos(): RecentGithubRepo[]
export function clearRecentGithubRepos(): void
```

`recordGithubRepoUsage` is called from exactly two sites:

| Site | File | Existing line |
|---|---|---|
| Pin modal `onApply` callback | App.tsx | [App.tsx:26516](../src/App.tsx#L26516) |
| New Session → From GitHub autobind | App.tsx | [App.tsx:19453](../src/App.tsx#L19453) (already logs `[github pin] applied { source: 'autobind' }`) |

Both sites already update `setSessions` with the new binding. We add a single line per site that calls the helper after the state update. No duplication of the writes; helper centralizes capping, dedup, and observability.

### Context menu integration

The unbound and bound branches of the per-session context menu are both at [App.tsx:25378-25434](../src/App.tsx#L25378-L25434). The injection is identical in both branches: prepend a `recents` block built from `getRecentGithubRepos()` and the active gh account.

**Unbound tab (current behavior: single "Pin GitHub repo…" row):**

```
📌 yoavm7-code/glyph        ← recent 1 (active account)
📌 yoavm7-code/dotfiles     ← recent 2 (active account)
📌 acme-corp/api            ← recent 3 (other account, italics + smaller label)
──────────
Pin GitHub repo…            ← existing modal entry point, label clarified
```

**Bound tab (current behavior: "View on GitHub", "Change pinned repo…", "Unpin"):**

```
View on GitHub
──────────
📌 yoavm7-code/dotfiles     ← recent 1
📌 acme-corp/api            ← recent 2
──────────
Change pinned repo…
Unpin                       ← danger tone, unchanged
```

The recent chip's click handler runs the same validate-then-apply flow as below, and writes a new MRU entry on success (which moves it to the top for next time).

**Empty state:** if `recentGithubRepos` is empty (or all entries fail the "is this account known to gh" filter), no separator, no header — the menu shows exactly what it shows today. First-time users see no UI change until they Pin or clone their first repo.

**Cross-account row treatment:** other-account entries (when active-account has < 5 recents and we fill the remainder) render with a slightly muted label and the account login prepended in a subdued color: `@work-account · acme-corp/api`. Active-account entries show only `owner/repo`. The user can always tell which account a chip belongs to without crowding the menu.

**Truncation:** display labels are capped at 32 chars total. Overflow → middle-truncate `very-long-owner/very-long-repo-name` → `very-long-…/…repo-name`. Full name in `title=` tooltip.

### Click flow

When the user clicks a recent chip:

1. Console log: `[github recents] click { host, account, repo, currentCwd }`.
2. Frontend reads the current tab's `workspaceCwd`.
3. Frontend invokes new backend command `glyph_github_cwd_remote_matches(cwd, expected_remote_url) -> Result<bool, String>`. Backend reads `<cwd>/.git/config` (or shells out to `git -C <cwd> remote get-url origin`), canonicalizes both URLs (strip trailing `.git`, normalize `https://` vs `git@`), compares.
4. If `false`: show inline error toast (existing toast system in App.tsx). Message: "This folder's git remote doesn't match `<owner/repo>`. The repo at this tab is `<actual remote or 'not a git repo'>`." Console log: `[github recents] validate_fail { reason }`.
5. If `true`: invoke existing `glyph_github_validate_binding` (same path the Pin modal uses) to confirm gh-side access. On success, apply the binding via `setSessions`, log `[github recents] applied`, and re-record the usage (bumps `lastUsedAt`).
6. On any other failure (network, gh signed out, etc.): toast the message, keep the chip in the list, no state mutation.

### New backend command

`src-tauri/src/github/preflight.rs` (new file inside the existing `github` module from the parent plan):

```rust
#[tauri::command]
pub async fn glyph_github_cwd_remote_matches(
    cwd: String,
    expected_remote_url: String,
) -> Result<bool, String> {
    // Run `git -C <cwd> remote get-url origin` as a subprocess.
    // Canonicalize both URLs (strip .git, normalize scheme, lowercase host).
    // Return Ok(true) on match, Ok(false) on git-repo-but-different-remote,
    // Err on not-a-git-repo or git-not-installed.
    log::info!("[github recents] cwd_remote_matches start cwd_len={} expected={}",
               cwd.len(), expected_remote_url);
    // ...
}
```

URL canonicalization rules:

- Strip trailing `.git` from both sides.
- Strip trailing `/` from both sides.
- Lowercase the host.
- Treat `git@github.com:owner/repo` as equivalent to `https://github.com/owner/repo`.

Registered in `lib.rs` alongside the other `glyph_github_*` commands.

## Settings audit (rule 15)

Two controls added to the existing GitHub group in [SettingsView.tsx](../src/SettingsView.tsx). Both live next to the existing "Per-repo tokens" / "Default account" rows from the parent plan.

| Setting | Default | Why exposed |
|---|---|---|
| Remember recent GitHub repos | on | Privacy-conscious users may not want this list at rest. Off = no writes; existing list is preserved unless they also click Clear. |
| Clear recent repos | (action button, disabled when empty) | The list is yours; you should be able to wipe it. Especially after working in a shared/contractor account. |

Intentionally NOT exposed:

- Max displayed count (always 5). Adding a `3/5/7` selector is the lazy-user-anti-pattern; the right answer is one obvious number.
- Per-account toggles. Either you remember or you don't.
- Sort algorithm choice. "Mixed with active-floats-to-top" is the right answer; tuning it would be cargo-cult control surface.

## Observability plan (rule 14)

Frontend logs use `console.info('[github recents] <step>', { ... })`. Backend uses `log::info!("[github recents] <step> ...")`. No tokens, no PATs in any field.

| Step | Side | Format |
|---|---|---|
| Settings loaded | FE | `[github recents] hydrate { count, oldest_ms_ago, newest_ms_ago }` |
| Record usage | FE | `[github recents] record { source, host, account, repo, listSize }` |
| Menu rendered | FE | `[github recents] menu_render { uid, displayed, total, activeAccount }` |
| Chip clicked | FE | `[github recents] click { host, account, repo, currentCwd }` |
| Cwd preflight start | BE | `[github recents] cwd_remote_matches start cwd_len=<n> expected=<url>` |
| Cwd preflight result | BE | `[github recents] cwd_remote_matches result match=<bool> ms=<n>` |
| Validate via gh API | FE | `[github recents] validate_start { repo }` → reuses existing `glyph_github_validate_binding` logs |
| Apply success | FE | `[github recents] applied { uid, repo, source: 'recents' }` |
| Apply fail | FE | `[github recents] fail { reason }` (reason ∈ `not-a-git-repo`, `wrong-remote`, `api-validation`, `network`, `gh-signed-out`) |
| Clear | FE | `[github recents] clear { prevCount }` |
| Toggle off | FE | `[github recents] disabled` |

The bound "Change pinned repo" path reuses the same `[github recents] *` namespace — the source of the click (recent chip vs full modal) is in the log payload, not the namespace.

## Security plan (rule 13)

Inherits the parent plan's threat model. New surface is small and metadata-only.

| Surface | Threat | Mitigation |
|---|---|---|
| `recentGithubRepos` storage in glyph-settings.json | Leaking *which* repos the user works on | The list is local-only, no telemetry, no sync. Same trust level as the user's local git checkouts. Acceptable. No tokens are ever stored in this array. |
| Path rendering in menu | XSS via crafted repo name | React handles escaping; we render via JSX text nodes, not `dangerouslySetInnerHTML`. Repo names are also validated by `glyph_github_validate_binding` at write time against `^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$` (parent plan rule). |
| Cwd preflight via subprocess | Path traversal in the `cwd` argument | `cwd` arrives from the React side as `target.workspaceCwd`, which is controlled by Glyph's own session model. No user-typed paths flow into this command. Backend additionally canonicalizes via `Path::canonicalize()` before running git. |
| Stale account in recents | User signs out of `gh`, a recent for that account still appears | Filter at menu-render time: if `accountLogin` is not in `gh auth status --json hosts`, the entry stays in storage (in case the user signs back in) but is excluded from the menu. No silent failure on click. |
| URL canonicalization gap | Attacker pre-seeds an entry whose `remoteUrl` matches the real one after canonicalization but points elsewhere pre-canonicalize | Not actually a threat in a local-only store the attacker has no write access to. Listed for completeness. |
| Token revoked between record and use | User revokes GH OAuth, clicks recent, validate fails | Existing `glyph_github_validate_binding` returns 401 → toast "Sign in to GitHub" → existing reauth path. Same as any other GH action. |

## Cost implications (rule 8)

Zero ongoing cost. No new external services. Per click:

- One extra subprocess: `git remote get-url origin`. ~10ms local.
- One existing API call: `glyph_github_validate_binding` (already in the parent plan's budget; ~1 request per click, well inside the 5000/hr per-user limit).

No model API cost, no storage cost.

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Recents only in the Pin modal (option A from chat) | Three clicks from cursor to bound (right-click → Pin → chip). Fails rule 10's lazy-user bar. Modal is the right place for a "fallback" Recent section if we ever build one, but it can't be the primary surface. |
| Submenu cascade (option C from chat) | `ContextMenuShell` has no submenu variant. Adding one requires a new `ContextMenuItem` kind, cascade positioning with RTL flip, hover-open delay, keyboard nav (arrow keys to enter/exit submenu), measurement clamping for the child panel. Doubles the scope of a small feature. If menu bloat ever becomes a real complaint, we promote inline → cascade as a focused follow-up — data model and validation paths stay identical. |
| Recents fed only by Pin | Misses the New Session clone case, which is the more common entry path. A user who just cloned `acme/api` to start a session would not see it next time. Pin + New Session both feed the same store. |
| Disable stale-cwd chips (option Q3-a) | Hides useful recents. A chip whose cwd doesn't match *this* tab might match the *next* tab the user right-clicks; pre-disabling is over-eager. Validate-at-click is the right granularity. |
| Auto-clone on stale-cwd click (option Q3-c) | Pin's contract is "the repo is already at this tab's cwd." Silent re-clone would overwrite a workspace the user is actively using. Way too aggressive for a single-click chip. |
| Per-account separate stores | A single global store with active-floats-to-top is strictly simpler and produces the same surface for the common case. Per-account would matter only if we wanted account-isolated *privacy* between recents, which is not a stated requirement. |
| Configurable max-displayed count | Lazy-user-anti-pattern. Five is the right number; tuning it would be a knob nobody touches. |
| Store unlimited / display first 5 | Unbounded local growth and slower hydration with no visible benefit. Cap at 10 stored matches the "5 displayed × buffer for cross-account" sizing exactly. |
| Sync recents across devices | Out of scope. Glyph has no sync layer today; building one for one feature is wrong. |
| Pin order by manual user reordering (drag handles) | Recency is a better default than user-curated order for an MRU list. If users ask for pinning *inside* the recents, we can add a star icon as a follow-up. |

## i18n keys (under existing `chrome:menus` and new `github` namespaces)

In [src/i18n/locales/en.ts](../src/i18n/locales/en.ts) and matching he.ts:

| Key | English | Hebrew |
|---|---|---|
| `chrome:menus.recentGithubHeader` | (used as group label if we add one — TBD during impl) | — |
| `chrome:menus.recentGithubChip` | `{{repo}}` (the chip itself; we build the label inline) | `{{repo}}` |
| `chrome:menus.recentGithubChipCrossAccount` | `@{{account}} · {{repo}}` | `‫@{{account}} · {{repo}}‬` (per-line `detectDir`) |
| `github:recents.errorWrongRemote` | `This folder's git remote is {{actual}}, not {{expected}}.` | `התיקייה הזו מקושרת למאגר {{actual}} ולא ל־{{expected}}.` |
| `github:recents.errorNotGitRepo` | `This folder isn't a git repo.` | `התיקייה הזו אינה מאגר git.` |
| `github:recents.applied` | `Pinned to {{repo}}.` | `הוצמד למאגר {{repo}}.` |
| `github:settings.rememberToggle` | `Remember recent GitHub repos` | `זכור מאגרי GitHub אחרונים` |
| `github:settings.clearButton` | `Clear recent repos` | `נקה מאגרים אחרונים` |
| `github:settings.clearConfirm` | `Clear all {{count}} recent repos?` | `לנקות את כל {{count}} המאגרים האחרונים?` |

Hebrew strings reviewed for AI-tells (rule 5): no `–`, no smart quotes, no "ניתן לציין כי…" filler. Multi-line strings are not used here; each is a single line so per-line `detectDir` reduces to a single direction decision.

## File-level change list

**New files:**
- `src/hooks/useRecentGithubRepos.ts` — single source of truth for read / record / clear. Pure functions reading/writing through the existing settings layer.
- `src-tauri/src/github/preflight.rs` — `glyph_github_cwd_remote_matches` command.

**Modified files:**
- `src/App.tsx`
  - Bump `CURRENT_GLYPH_SETTINGS_SCHEMA_VERSION`.
  - Add `recentGithubRepos: RecentGithubRepo[]` to `GlyphSettings`.
  - Inject recents block into the per-session context menu at [App.tsx:25378-25434](../src/App.tsx#L25378-L25434).
  - Call `recordGithubRepoUsage()` in the Pin modal `onApply` at [App.tsx:26516](../src/App.tsx#L26516).
  - Call `recordGithubRepoUsage()` in the New Session autobind at [App.tsx:19453](../src/App.tsx#L19453).
  - Add active-account read via existing `glyph_github_list_accounts` Tauri command.
- `src/components/SettingsView.tsx` — add toggle + Clear button under the existing GitHub group.
- `src/i18n/locales/en.ts`, `src/i18n/locales/he.ts` — new keys above.
- `src-tauri/src/lib.rs` — register the new Tauri command in `tauri::generate_handler!`.
- `src-tauri/src/github/mod.rs` — `pub mod preflight;`.

**No changes to:**
- `PinGitHubRepoModal.tsx` — modal stays the catch-all path, unchanged.
- `NewSessionFromGitHubModal.tsx` — the clone flow is upstream of the binding; we record after binding.
- Any other context menu.

## Open questions (resolve during execution or surface to Yoav)

1. **Cross-account chip styling:** is `@account · owner/repo` clear enough, or do we want a small avatar/icon? Default: text only for v1, can iterate.
2. **What if `gh` is not signed into the account a recent belongs to?** Plan: filter out at menu-render time, log `[github recents] filtered { account, reason: 'gh-signed-out' }`. Don't surface as an error to the user — they'll see the chip again if they sign back in.
3. **Header row in the menu ("Recent" label)?** Default: no header — the chip icons (📌) and the separator are enough visual grouping. Lazy-user (rule 10): fewer rows beats labeled rows when the icons carry the meaning.
4. **Bound-tab "Change pinned repo" recents:** the chips in the bound branch will most often fail the cwd preflight (the cwd is already pinned to a different repo). Is this OK? Yes — clicking a recent chip on a bound tab to switch repos almost always means the user actually wants to *open a new tab in that repo*, not switch this one. The error toast can include a "New session in this repo?" CTA. **Likely v1.1, not v1.** For v1 the toast is just the error message.

## Validation gate

Before merging:

1. Manual: Pin repo A to tab 1, Pin repo B to tab 2. Right-click tab 3 (unbound). Verify both A and B appear as chips in correct recency order. Click A → tab 3 binding applied (assuming tab 3's cwd is repo A's clone).
2. Manual: same setup, but tab 3's cwd is unrelated. Click A → error toast appears, no binding change.
3. Manual: New Session → From GitHub → clone repo C. Right-click any other tab. Verify C appears in recents.
4. Manual: Settings → toggle Remember off. Pin a new repo D. Right-click another tab. Verify D does NOT appear in recents. Toggle back on. New Pin of repo E DOES appear.
5. Manual: Settings → Clear recent repos. Confirm. Right-click any tab. Verify the recents block is gone.
6. Manual (multi-account): with personal + work signed in, Pin one repo per account. Right-click any tab. Verify the active account's repo floats to top and the cross-account chip shows `@account · ...` prefix.
7. Unit (Rust): canonicalization tests for `glyph_github_cwd_remote_matches` — `git@github.com:owner/repo` vs `https://github.com/owner/repo` vs `https://github.com/owner/repo.git` all canonicalize equal.
8. Unit (Rust): preflight returns Err for non-git directories, Ok(false) for git directories with a different remote.
9. Logs sanity: every step above produces the expected `[github recents] *` line. No token, no PAT visible in any payload.

## Approval

Pending. Confirmed with Yoav 2026-05-26 on the four design decisions in the "Design decisions" table. This plan is what executes once Yoav says "go."
