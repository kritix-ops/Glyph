# `src-tauri/binaries/`

Bundled native binaries Glyph ships alongside its own executable.

Currently houses one binary:

- **`gh.exe`** — the GitHub CLI. Resolved by [`src-tauri/src/github/binary.rs`](../src/github/binary.rs) at runtime. Owns the GitHub auth dance, keychain storage, multi-account switching, and GHES support so Glyph never ships its own OAuth App. See [`_plans/2026-05-23-github-management.md`](../../_plans/2026-05-23-github-management.md).

## Why it is not committed

`gh.exe` is ~15 MB. Committing it bloats git history fast and forks the trust story (any maintainer with push access could swap the binary out). Instead the binary is fetched on demand by [`scripts/fetch-gh.ps1`](../scripts/fetch-gh.ps1), which:

1. Downloads the pinned release ZIP from `github.com/cli/cli/releases`.
2. Verifies SHA-256 against GitHub's published `gh_<version>_checksums.txt`.
3. Extracts `bin/gh.exe` here.
4. Runs `gh --version` to confirm the binary reports the expected version.

This folder is in [`.gitignore`](../../.gitignore); only this README is tracked.

## How to populate this folder

From the repo root, in PowerShell:

```pwsh
pwsh -ExecutionPolicy Bypass -File src-tauri/scripts/fetch-gh.ps1
```

The script is idempotent — re-run it any time to refresh or after bumping `$GhVersion`.

## Dev fallback when this folder is empty

`binary.rs::gh_path` looks here first, then falls back to a PATH lookup. So in development, an empty `binaries/` folder is fine if you already have `gh` installed system-wide. Production builds (`tauri build`) need the bundled binary present — that is where the fetch script becomes a CI requirement.

## Bumping the pinned version

Edit `$GhVersion` near the top of [`scripts/fetch-gh.ps1`](../scripts/fetch-gh.ps1) and re-run the script. Glyph's runtime does not pin the gh version — it accepts whatever is at this path — so the only enforcement is the fetch-side check that the binary self-reports the expected version after extraction.
