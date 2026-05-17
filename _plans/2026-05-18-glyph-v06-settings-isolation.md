---
project: Glyph
date: 2026-05-18
status: planned, alignment complete, ready to implement
authors: Yoav, Claude (Opus 4.7)
phase: 0.6 (per-account settings.json isolation)
related:
  - 2026-05-16-glyph-isolated-auth.md (v0.3 — single-account isolation)
  - 2026-05-17-glyph-multi-account.md (v0.5 — N accounts, council flagged settings.json as the remaining gap)
---

# Glyph v0.6 — per-account settings.json isolation

## Context

The 2026-05-17 council unanimously flagged `~/.claude/settings.json` as the **only remaining isolation gap** after v0.5 shipped. `CLAUDE_CONFIG_DIR` relocates credentials + projects + session history + MCP auth cache, but `settings.json` (containing `hooks`, `apiKeyHelper`, `env`, `mcpServers`, plus user prefs) stays global. Result: a hook added for the Personal account also fires under the Work account — the "leak company tokens" headline the Contrarian warned about.

PR1 already de-risked the fix technically: the `claude` CLI exposes `--settings <file-or-json>` and `--setting-sources <user,project,local>` flags. This phase wires them in.

## Goals

1. Every `claude` spawn under account X reads ONLY account X's settings.json. Edits to `~/.claude/settings.json` no longer affect Glyph.
2. Account-level isolation is **complete** — not "credentials separate, hooks shared," but actually per-account everything that lives in settings.json.
3. UX continuity: on v0.6 first launch, every existing account inherits the user's current `~/.claude/settings.json` content as a starting point. From there each account is independently editable.

## Constraints

- We will NOT modify `~/.claude/settings.json`. The user's global file is left untouched (still used by terminal `claude` and other clients).
- We will NOT build a structured form editor for per-account settings in v0.6. "Edit settings.json" opens the file in the user's default editor (raw JSON). Form editor is v1.0 polish.
- We will NOT delete or re-organize the existing account dir layout — settings.json sits next to .credentials.json under `accounts/<uuid>/`.

## Decisions (Yoav-approved 2026-05-18)

| Q | A |
|---|---|
| Migration: seed per-account settings from where? | **Copy `~/.claude/settings.json` into each account's settings.json on first v0.6 launch.** Idempotent flag in accounts.json. |
| Per-account scope: full or security-only subset? | **Full schema.** Per-account everything (hooks, apiKeyHelper, env, mcpServers, permissions, enabledPlugins, theme, etc.). Simpler model. |
| Editor UX | **"Edit settings.json" link in Settings → Accounts row → opens file in OS default editor.** Cheap to ship, advanced-user friendly. |
| Disclosure card | **Replace with positive confirmation:** "Settings are now isolated per-account. `~/.claude/settings.json` is no longer read by Glyph spawns." |

## Approach

### Backend (lib.rs)

1. **`seed_account_settings_from_global(app, account_id)`** — copies `~/.claude/settings.json` into `accounts/<uuid>/settings.json` if the per-account file doesn't exist yet. Idempotent. Logged as `[glyph account] seed_settings`.

2. **`ensure_v05_migrated` extension** — after the existing migration / fresh-install branches, iterate every account in accounts.json and call `seed_account_settings_from_global` for each. Combined with `multi_account_tos_acknowledged_at`-style flag (`per_account_settings_seeded: bool`) so the seed pass runs once per install.

3. **`ensure_first_account` + `glyph_add_account`** — also call seed for newly-created accounts. New accounts get the same starting point as migrated ones.

4. **`glyph_claude_command_for(app, account_id)`** — now appends:
   - `--settings <accounts/<uuid>/settings.json>` (force per-account settings file)
   - `--setting-sources project,local` (explicitly skip `user` so `~/.claude/settings.json` is never read for this spawn)

   Both project + local sources are kept so per-project `.claude/settings.json` overrides still work (a feature, not a leak — those are codebase-scoped, not user-scoped).

5. **`glyph_claude_command_unauth()`** — also gains `--setting-sources project,local` so even preflight (`claude --version`, shim-sanity `auth status --json`) doesn't trigger user-level hooks. This prevents unrelated hooks from firing during Glyph's startup checks.

6. **`glyph_open_account_settings_file(account_id)`** — new Tauri command. Resolves to `accounts/<uuid>/settings.json`, calls the existing `open_with_default_app` mechanism. If file doesn't exist (edge case), seeds it first.

### Frontend (SettingsView.tsx AccountsSection)

1. **Sharing & Security card REPLACED** — the old "these settings are SHARED" warning swapped for a positive confirmation:
   > "Settings are isolated per-account. Glyph's spawns no longer read `~/.claude/settings.json` — each account has its own settings file under `accounts/<id>/settings.json`."

2. **"Edit settings.json" link per account row** — small text button (next to Refresh / Remove). Click → invokes `glyph_open_account_settings_file`. Tooltip explains "Opens this account's settings file in your default JSON editor."

3. **i18n strings** added: card title + body, link label, link tooltip.

### Migration safety

- `seed_account_settings_from_global` ONLY writes if the per-account file doesn't exist. Subsequent launches see the file already present and no-op.
- Failure to read `~/.claude/settings.json` (missing or unreadable) is non-fatal — account starts with empty settings, user can populate via the editor link.
- The `per_account_settings_seeded` flag in accounts.json tracks whether the migration pass has run. Even if the user manually deletes per-account settings files, we don't re-seed without their action (avoids silently restoring deleted hooks).

## Security (rule 13)

| Concern | Mitigation |
|---|---|
| Existing user with malicious hook in ~/.claude/settings.json | The seed COPIES the hook into every account on first v0.6 launch. User who didn't want it everywhere now has it everywhere — temporarily. They can then remove it per-account via the editor. **Documented in the v0.6 release notes:** "Existing hooks are duplicated into each account on first launch; review per-account if you want different behavior." |
| Path traversal via accountId | account_dir_for already validates accountId (no `/`, `\`, `..`, `:`). Same guard covers the settings file path. |
| --settings flag injection | Path is server-resolved, never frontend-supplied. |
| Per-project settings.json (in workspace) leaking secrets | Out of scope — that's the user's own codebase config. `project,local` sources are kept honoring this; if a workspace's .claude/settings.json has hooks, they apply to all accounts that open that workspace. This matches the CLI's normal behavior. |
| User edits accounts/<uuid>/settings.json with bad JSON | The CLI's existing settings parser handles bad JSON; spawn would fail with a clear error. We surface that via the existing stderr stream. |

## Observability (rule 14)

| Event | Log |
|---|---|
| Startup seed pass | `[glyph account] seed_settings start global=<path> accounts=<count>` |
| Per-account seed | `[glyph account] seed_settings copied account=<uuid>` OR `skipped reason=<exists|no_global>` |
| Seed pass complete | `[glyph account] seed_settings done seeded=<count> skipped=<count>` |
| Spawn (per-account) | extends existing log with `settings=<path> setting_sources=project,local` |
| User opens settings file | `[glyph account] open_settings_file account=<uuid>` |

## Settings audit (rule 15)

No new user-visible settings introduced. The per-account settings file itself IS the settings — controlled per account.

## Cost implications (rule 8)

Zero new costs. Reading + copying a JSON file is local I/O. No new API calls.

## Acceptance criteria

1. Existing v0.5 install with hooks in `~/.claude/settings.json`: on first v0.6 launch, each account has those hooks COPIED into `accounts/<uuid>/settings.json`. Verify by listing both files.
2. After v0.6 ships, edits to `~/.claude/settings.json` do NOT affect any Glyph spawn (verify by running `claude -p` from within Glyph after editing — old behavior persists).
3. Edits to `accounts/<uuid>/settings.json` take effect on next spawn for THAT account only.
4. The Sharing & Security card in Settings → Accounts shows the positive confirmation, NOT the old warning.
5. Clicking "Edit settings.json" on an account row opens the per-account file in the user's default editor (probably VS Code or Notepad on Windows).
6. New account added in v0.6 ALSO gets the seed (its settings.json is copied from `~/.claude/settings.json` at add-time).
7. Observability logs show the seed pass on first launch and the spawn-time settings path on every claude spawn.

## Out of scope (deferred to later)

- Structured form UI for per-account settings (toggles for hooks/MCP/etc.) — v1.0 polish.
- Diff view between per-account settings and global — could be useful for "what's different here?" but premature.
- Settings sync across accounts (e.g. "apply this hook to all accounts") — anti-isolation; only worth building if users ask.
- macOS / Linux support — same gate as v0.3 / v0.5.
