# Global CLAUDE.md loading in Glyph

**Date:** 2026-05-24
**Status:** Approved, in progress
**Driver:** Yoav — "does glyph listen to the global claude.md? It must."

## Goal

Every `claude` spawn that originates inside Glyph must load **all levels** of
CLAUDE.md by default, the same way the terminal CLI does for that user.

Concretely the four levels Anthropic documents:

1. **Enterprise policy** — already loaded by the CLI regardless of any flag.
2. **User memory** — `~/.claude/CLAUDE.md` (+ recursive `@path` imports + a
   user-level `rules/*.md` directory if present).
3. **Project memory** — `<workspace>/CLAUDE.md` and `<workspace>/.claude/CLAUDE.md`
   (and parent directories).
4. **Project rules** — `<workspace>/.claude/rules/*.md` at the project level
   and every parent directory.

Today Glyph loads only #1, #3, #4. #2 is silently stripped. See "Root cause"
below.

This must be **default ON for every user**. The Settings layer (per rule 15)
exposes one opt-out toggle for the rare power user who wants the old
isolated behavior.

## Root cause

[lib.rs:4857](../src-tauri/src/lib.rs#L4857) — every Glyph-issued `claude`
spawn passes:

```rust
cmd.arg("--setting-sources").arg("project,local");
```

Anthropic's docs (verified via Context7 against the live `code.claude.com`
source):

> `"user"` loads from `~/.claude/`, `"project"` loads from `./.claude/` in
> cwd. Together they give the agent access to CLAUDE.md, skills, hooks, and
> permissions from both locations.

By omitting `"user"`, the CLI never reads `~/.claude/CLAUDE.md`. The flag
was added in Phase 0.6 to prevent the user's terminal-mode `apiKeyHelper`
script and `hooks` from firing inside Glyph — both of which would
break Glyph's isolated multi-account auth model. The intent was correct;
the collateral damage (no user CLAUDE.md) was a miss.

## Decision

**Read user-level memory files in Rust and inject them via
`--append-system-prompt`.** Keep `--setting-sources project,local` so the
Phase 0.6 hooks/apiKeyHelper isolation stays intact.

Why this over reversing `--setting-sources`:

- Adding `"user"` back enables `apiKeyHelper` (would override Glyph's
  per-account OAuth credential — silently routes paid usage through the
  user's personal API key) and `hooks` (would fire user shell scripts on
  every tool call inside Glyph). Both are real failure modes the Phase 0.6
  isolation was designed to prevent.
- A Rust-side reader gets us the one thing Yoav explicitly asked for
  (CLAUDE.md content) without the bundle deal.
- `--append-system-prompt` is already used by Glyph at
  [lib.rs:356](../src-tauri/src/lib.rs#L356) for the AskUserQuestion nudge,
  so the injection seam exists.

### Rejected alternatives

**B — Add `"user"` to `--setting-sources`.**
Cleanest at the wire level (native CLI memory loader handles every edge
case including imports we haven't thought of), but reverses the deliberate
Phase 0.6 isolation. Re-enables `apiKeyHelper` (account leak) and `hooks`
(unexpected shell execution). Rejected unless we add a settings-sanitizer.

**C — Synthesize a sanitized user-level `settings.json` and pass it
via `--settings`, then add `"user"`.**
Lets us use the native loader without re-enabling the dangerous fields.
Strictly better long-term answer, but requires reading the user's real
`~/.claude/settings.json`, stripping `apiKeyHelper` / `hooks` / `env`,
writing to a per-account temp file, keeping it in sync as the user edits
their settings, and re-testing the matrix Glyph's Phase 0.5 plan already
verified. Real maintenance surface for a future PR — not for this one.

## Loader behavior

Lives in a new module `src-tauri/src/user_memory.rs` exposed via a single
`fn load_user_memory_prompt(app: &AppHandle) -> Option<String>` call.

Files read (all optional — missing files are silent no-ops):

1. `<HOME>/.claude/CLAUDE.md` — the primary user memory file.
2. `<HOME>/.claude/rules/*.md` — every `.md` directly inside the rules
   directory, sorted lexicographically for stable ordering. Matches the
   `.claude/rules/` convention the CLI uses at the project level (per
   the Anthropic docs) and reflects observed behavior on Yoav's setup
   where `~/.claude/rules/context7.md` is loaded today. Only top-level
   `*.md` — we do **not** recurse into subdirectories, because there
   is no documented convention there and we don't want to surprise
   users by reading files they didn't intend Glyph to see.

`@path` imports inside any of the above are resolved recursively:

- Syntax: `@<path>` where `<path>` starts with `~`, `/`, `\`, a drive
  letter (`C:\`), `.`, or alphanumeric. Bounded by the next whitespace
  character. Matches Anthropic's documented examples.
- `~` resolves to the user's home directory.
- Relative paths resolve against the *importing* file's directory
  (NOT the workspace cwd — matches CLI semantics).
- Cycle detection via a `HashSet<PathBuf>` of canonicalized paths
  carried through the recursion.
- Depth cap at 5 levels — same as the value the CLI uses (verified
  against the docs).
- Missing imports: log a warning, skip silently. Don't fail the spawn.

Output shape passed to `--append-system-prompt`:

```
# Glyph: user memory (loaded from ~/.claude/CLAUDE.md and ~/.claude/rules/)

<CLAUDE.md contents, with @-imports expanded inline>

<rules/*.md contents, separated by --- and the source filename>
```

The header line makes it obvious in any debug dump that this content
came from the user-memory loader, not from a system-prompt mistake.

### Size guard

Total injected memory capped at **128 KiB** (post-import-expansion). If
the user's memory exceeds this, we truncate with a clear marker:

```
[...truncated by Glyph at 128 KiB to keep prompts sane...]
```

128 KiB is generous — Yoav's CLAUDE.md is ~14 KiB and his rules/context7.md
adds ~700 B. A user would need a wildly outsized memory tree to hit this.
The cap exists to prevent a runaway `@`-import (a symlink loop the cycle
detector somehow missed, or a multi-MB log file someone pointed `@` at).

## Three spawn sites to update

The loader gets called from every place that runs `claude` with user-
facing prompts. NOT preflight (`claude --version`, `claude auth status`):
those don't need memory and shouldn't pay the IO cost.

1. **`start_session`** ([lib.rs:282+](../src-tauri/src/lib.rs#L282)) — the
   primary streaming session. Loader output gets prepended to the
   existing AskUserQuestion-nudge `--append-system-prompt` string.

2. **`glyph_oneshot_prompt`** ([lib.rs:2933+](../src-tauri/src/lib.rs#L2933))
   — chat-prompt backend used by `/init`-style internal commands. These
   need CLAUDE.md too (a user's standing style rules apply to one-shot
   tasks just as much as streaming ones).

3. **`glyph_fork_session_summary`** ([lib.rs:3009+](../src-tauri/src/lib.rs#L3009))
   — fork-briefing generator. Same reasoning as oneshot.

## Settings layer (rule 15)

One new key, default **ON**, in the existing `harness` namespace:

```jsonc
{
  "harness": {
    "loadUserMemory": true   // default: true. Restart required.
  }
}
```

Surfaced in `SettingsView.tsx` under the "Claude Coverage" section
alongside `includeHookEvents` and `includePartialMessages`, since this
is the same conceptual group ("what does Glyph hand to the CLI on
spawn"). New i18n strings in both `en.ts` and `he.ts`:

- `claudeCoverageSection.loadUserMemory` — toggle label
- `claudeCoverageSection.loadUserMemoryHint` — explains what it loads
  and why a power user might disable it

Settings reader at spawn time:

```rust
let load_user_memory =
    read_glyph_bool_setting(&app, "harness.loadUserMemory", true);
```

Note the default `true` — opposite of the existing flags. This is per
the user's explicit "should be default" requirement.

## Observability (rule 14)

Loader emits at `info` (Rust) under the `[user-memory]` namespace:

- `[user-memory] load start home=<path>` — entry
- `[user-memory] load skipped (setting harness.loadUserMemory=false)` — opt-out hit
- `[user-memory] CLAUDE.md found bytes=<n> path=<p>` — main file read
- `[user-memory] CLAUDE.md missing path=<p>` — main file absent (most users)
- `[user-memory] rules dir found count=<n> path=<p>` — rules dir walked
- `[user-memory] @-import resolved depth=<d> path=<p> bytes=<n>` — per import
- `[user-memory] @-import missing depth=<d> path=<p>` — warn
- `[user-memory] @-import cycle skipped path=<p>` — warn
- `[user-memory] @-import depth cap hit path=<p>` — warn
- `[user-memory] @-import outside-home skipped path=<p>` — info (allowed
  but logged so debugging non-loading imports is trivial)
- `[user-memory] truncated at <cap> bytes original=<n>` — warn if cap hit
- `[user-memory] load done total_bytes=<n> files=<n> duration_ms=<n>` — exit

Spawn-site logs add one line per site so the field can see the
end-to-end flow without grepping the loader:

- `[stream spawn] user-memory injected bytes=<n>` — in `start_session`
- `[oneshot spawn] user-memory injected bytes=<n>` — in `glyph_oneshot_prompt`
- `[fork spawn] user-memory injected bytes=<n>` — in `glyph_fork_session_summary`

## Security & safety (rule 13)

What this change exposes:

- The CLI now sees more system-prompt content (the user's own memory).
  That's the explicit goal. The user controls the content.

What this change deliberately does **not** do:

- Does NOT re-enable `apiKeyHelper`. Glyph's per-account OAuth credential
  remains the only auth path. Verified by keeping `--setting-sources
  project,local` unchanged.
- Does NOT execute any user-level `hooks`. Hooks fire on tool events;
  setting-sources controls hook discovery. By staying on
  `project,local`, user-level hooks remain inert inside Glyph.
- Does NOT read arbitrary files. The loader reads exactly:
  `<HOME>/.claude/CLAUDE.md`, `<HOME>/.claude/rules/*.md`, and files
  reachable from those via `@`-imports. Imports outside `<HOME>` are
  allowed (a documented use case in the Anthropic docs) but logged.
- Does NOT recurse into `~/.claude/` subdirectories beyond `rules/`.
  No surprise loading of credentials, sessions, projects, etc.

Path-traversal guard: every resolved `@`-import path is canonicalized
before being read or added to the cycle set. Symbolic-link loops are
caught by the cycle detector. The 128 KiB cap is the second line of
defense if something somehow slips through.

PII/credentials in logs: we log path strings, byte counts, and
durations only. **Never** log file contents.

## Testing checklist

Manual (no automated tests in this repo for the spawn path; mirroring
the existing pattern for `harness.includeHookEvents` which also ships
test-free):

1. **Default-on works.** Fresh Glyph install, user has `~/.claude/CLAUDE.md`
   with a recognizable rule ("Always end every assistant message with
   the marker XYZ123"). Spawn a session. Assistant output contains XYZ123.
2. **Missing file is silent.** Rename `~/.claude/CLAUDE.md` away. Spawn
   a session. No error, no banner, session works.
3. **Rules dir gets picked up.** Add `~/.claude/rules/test.md` with
   a different marker. Marker appears in output.
4. **`@`-imports resolve.** Add `@~/.claude/rules/test.md` to CLAUDE.md
   and confirm content appears (would already work via #3, but tests
   the import path specifically — point at a file in a directory we
   don't auto-walk).
5. **`@`-import cycle doesn't loop.** A.md imports B.md imports A.md.
   Loader completes, logs cycle warning, both files read once.
6. **Setting opt-out works.** Toggle `loadUserMemory=false` in Settings.
   Restart. Spawn a session. CLAUDE.md content NOT in output.
7. **Oneshot path works.** Trigger an internal `/init` (or any oneshot
   command). User memory is loaded.
8. **Fork briefing path works.** Open `/resume`, hit Fork (briefing).
   Briefing reflects user memory style.
9. **isolation intact.** `~/.claude/settings.json` has `apiKeyHelper`
   pointing at a test script that writes to a sentinel file. Spawn
   a Glyph session. Sentinel file NOT created (apiKeyHelper did NOT
   fire — confirms Phase 0.6 isolation is preserved).
10. **Logs trail.** Open DevTools / app log. The `[user-memory]` line
    series is present end-to-end for one spawn.

## Out of scope

- User-level **skills**, **agents**, **permissions** from `~/.claude/`.
  Not loaded today, not loaded after this change. Yoav asked for
  CLAUDE.md specifically — those other items would re-introduce the
  same isolation concerns as Option B/C above. Separate PR if desired.
- The exact `~/.claude/rules/` subdir convention is a "best-effort match
  observed behavior" call, not a documented spec. If Anthropic clarifies
  the rule later we revisit.
- Re-architecting Glyph's account-isolation model. Phase 0.5 / 0.6
  decisions stand.

## Migration

None. New default behavior applies on the first spawn after upgrade.
Users with `~/.claude/CLAUDE.md` immediately see their global rules
take effect. Users without one see no change.
