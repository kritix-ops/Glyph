# GitHub spike findings (gh CLI real-machine behavior)

**Date:** 2026-05-23
**Machine:** Windows 11, gh v2.92.0 (2026-04-28) at `C:\Program Files\GitHub CLI\gh.exe`, git v2.52.0.windows.1
**Spike for:** [2026-05-23-github-management.md](2026-05-23-github-management.md) validation gate
**Verdict:** All load-bearing assumptions in the parent plan hold. No architecture change. Three implementation-level findings documented below.

---

## Validation matrix

| Assumption | Spike command | Result |
|---|---|---|
| `gh auth status` returns parseable JSON for multi-account state | `gh auth status --json hosts` | Pass. Shape `{"hosts":{"<host>":[{state,active,host,login,tokenSource,scopes,gitProtocol},...]}}` |
| `gh auth token --user <login>` reads a specific user's token non-interactively | `gh auth token --user kritix-ops` | Pass. Exit 0, 40-char `gho_`-prefixed token on stdout, empty stderr, no newlines/CR |
| Tokens for non-active accounts are readable without `gh auth switch` | `gh auth token --user yoav-prog` and `--user aporia2026` while `kritix-ops` is active | Pass. Both return exit 0 with 40-char tokens. Global active state unchanged. |
| Bundled `gh.exe` at an arbitrary path works | Copy `C:\Program Files\GitHub CLI\gh.exe` to `%TEMP%\glyph-gh-spike\gh.exe`, invoke by absolute path | Pass. Version reports correctly. Same `tokenSource: keyring`. Sees all three accounts. |
| API validation endpoint works for per-session token check | `gh api /user --jq '{login,id,type,plan}'` | Pass. Returns parseable JSON. |
| Repo list returns enough fields for the New Session picker | `gh repo list --json nameWithOwner,description,pushedAt,isPrivate,defaultBranchRef --limit 3` | Pass. Flat JSON array; each entry has the requested fields; `defaultBranchRef.name` carries the default branch. |
| stdout/stderr separation is clean for token reads | redirect each separately | Pass. Token on stdout, stderr empty, exit code 0 is the reliable signal. |

## Important findings (implementation must handle)

### Finding 1 — `gh auth status --json` requires the `hosts` field

The `--json` flag is NOT a "dump everything" switch. Calling `gh auth status --json` with no field name fails with `Specify one or more comma-separated fields for --json`. The only available field is `hosts`. The Context7 docs hinted at structured output but did not call this out.

**Plan invocations are now: `gh auth status --json hosts`.**

### Finding 2 — `tokenSource` tells us if the token was downgraded to plaintext

From `gh auth login --help`: "If a credential store is not found or there is an issue using it gh will fallback to writing the token to a plain text file." On Yoav's machine all three accounts show `tokenSource: "keyring"`. If wincred is broken or `--insecure-storage` was used, `tokenSource` will be different.

**Implementation must check `tokenSource === "keyring"` before injecting `GH_TOKEN` into Claude's child env on Windows.** If anything else, refuse and surface: "Your GitHub token is stored in plain text. Fix Windows Credential Manager and re-sign-in before injecting it into a session." This is a non-obvious but real defense in depth.

### Finding 3 — `scopes` is a comma-separated string and accounts can be scope-incomplete

`scopes` field shape: `"gist, read:org, repo, workflow"`. Parse with `.split(", ")` (note the space after the comma).

On Yoav's machine, `aporia2026` is missing `workflow`. If a user picks an account that lacks a scope a workbench action requires (e.g., "Rerun check" needs `workflow`), the API will return 403.

**Implementation must check the account's scopes at session-start against the union of scopes the workbench actions need, and surface a one-click fix.** The fix wraps `gh auth refresh --user <login> --scopes workflow,...` (which opens the browser flow but only to request the missing scopes, not a full re-sign-in).

The minimum scope union for the full workbench:
- `repo` — read+write to repos, PRs, issues
- `read:org` — list org-affiliated repos
- `gist` — gh default; included for parity
- `workflow` — rerun checks, view workflow logs
- `notifications` — read+update notifications inbox

## Subprocess capture notes (for the Rust impl)

- `std::process::Command::new("gh.exe").args(["auth","token","--user",&login]).output()?` captures cleanly. `String::from_utf8(out.stdout)?.trim().to_string()` is the right pattern.
- Exit code is the reliable success signal; do not check for non-empty stdout alone (could be empty in edge cases we have not enumerated).
- Use `Stdio::null()` for stdin when running non-interactive subcommands (e.g., `auth token`, `auth status`, `api`, `repo clone`). This prevents accidental interactive prompts hanging the child.
- For the interactive `gh auth login --web` modal subprocess, stdin/stdout/stderr should be `Stdio::piped()`. The docs show stdout will contain:
  ```
  ! First copy your one-time code: XXXX-XXXX
  Press Enter to open github.com in your browser...
  ```
  Parse with `/! First copy your one-time code: ([A-Z0-9-]+)/`. Treat as a best-effort parse; if it fails, fall back to showing the raw stdout stream in the modal so the user can find the code manually.
- The interactive `gh auth login` process is best left running while the user signs in (it waits for the browser callback). Glyph polls `gh auth status --json hosts` every 500ms to detect the new account, then sends SIGINT/Ctrl-C to the still-running `gh auth login` process to wrap things up.

## Settings audit additions (from spike findings)

The parent plan's Settings audit should add:

- **"Re-add scopes"** button (active only when the bound account lacks a workbench-required scope). Wraps `gh auth refresh`.
- **Read-only display:** `tokenSource` of each known account, so the user can see if any are on plaintext storage and re-sign-in to fix.

## What we did NOT validate

- Interactive `gh auth login --web` against a clean (no-account) wincred. Skipped to avoid disturbing Yoav's existing auth state. The docs and the help output give us a defensible design; real behavior will be confirmed during implementation in a clean VM run.
- GHES auth. Same reason: no GHES host available to test against. `gh` supports it natively and the surface is just `--hostname <host>`; lowest risk of the unvalidated items.
- Behavior when `gh.exe` is bundled but a NEWER `gh` is on PATH. Likely fine (we invoke by absolute path) but worth a sanity check during the bundle-build job.

## Cleanup

Temp directory `%TEMP%\glyph-gh-spike\` removed at end of spike.
