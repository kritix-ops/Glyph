# Claude Code config UI — Permissions, apiKeyHelper, Hooks (per-account) + Skills, Agents (user-level)

Plan ID: `2026-05-25-claude-code-config-ui`
Status: Drafted, awaiting approval. No code touched yet.
Origin: User request 2026-05-25 ("I want Glyph to support user-level skills, agents, permissions, hooks, apiKeyHelper"). Rescoped 2026-05-25 after verification: see §1.1.

---

## 1. Goal

Give the Glyph user one place to view and edit five Claude Code configuration surfaces that today require hand-editing JSON files or shelling into skill/agent directories. Each surface targets the file Glyph actually reads when it spawns `claude`:

1. `permissions` (allow / deny / ask rules) — per-account `accounts/<uuid>/settings.json`
2. `apiKeyHelper` (script path) — per-account `accounts/<uuid>/settings.json`
3. `hooks` (event-triggered shell commands) — per-account `accounts/<uuid>/settings.json`
4. Skills — user-level under `~/.claude/skills/<name>/SKILL.md`
5. Subagents — user-level under `~/.claude/agents/<name>.md`

### 1.1 Why per-account for settings.json and user-level for skills/agents

Glyph's Phase 0.6 isolation passes `--setting-sources project,local` and `--settings <accounts/<uuid>/settings.json>` to every spawn (see `lib.rs:4978-5015`). That means:

- `~/.claude/settings.json` is **never read** by Glyph's `claude` subprocess. Editing it would only affect terminal-mode `claude` outside Glyph.
- The per-account file at `<app_local_data>/accounts/<uuid>/settings.json` is the file Glyph's `claude` actually loads — this is where Permissions, apiKeyHelper, and Hooks must live to have any effect inside Glyph.
- `CLAUDE_CONFIG_DIR` relocates **only** `.credentials.json` (verified at `lib.rs:4025-4028`). Skills, agents, and sessions stay at `~/.claude/skills/`, `~/.claude/agents/`, `~/.claude/projects/`. So skills and agents remain user-level and shared across Glyph accounts; editing them here writes the global files.

The initial request said "user-level". The honest re-scope: the user-level framing only fits skills and agents. The other three are per-account by Glyph's architecture, and editing the user-level copies would have no effect inside Glyph.

---

## 2. Non-goals (explicit, don't let them creep in)

- ❌ **No editing of `~/.claude/settings.json`.** Glyph never reads that file (Phase 0.6 isolation). A UI that edits it would mislead the user into thinking they're configuring Glyph. If we ever want to surface a "terminal-mode `claude` editor," that's a separate plan with explicit framing.
- ❌ **No project-level config** in v1. The project's local `.claude/settings.json` and `.claude/skills/` / `.claude/agents/` are out of scope. A merged/effective view per session is a v2 plan.
- ❌ **No create / no delete** in v1. The user chose "edit existing only." New skills, new agents, new hook entries, and new permission rules can be added through the existing per-list "Add row" affordances inside settings.json arrays, but Glyph does **not** scaffold new skill folders or new agent files in v1. That stays with `claude` itself or the user's editor.
- ❌ **No raw-JSON power mode** in v1. (Rejected Option C below.) The structured forms cover every shape that exists today. A "View raw JSON" toggle is a v2 add once the form layer has stabilised.
- ❌ **No hook runtime log viewer**. v1 lets you edit what runs; observing what ran is a follow-up.
- ❌ **No Skills marketplace browser**. Discovery of new skills is a separate concern (`enabledPlugins` is also out of scope here).
- ❌ **No secret storage for apiKeyHelper output**. The Secrets Vault plan (`_plans/2026-05-24-secrets-vault.md`) owns secret storage. This plan only exposes the **path** to the helper and a thin "Run it now" diagnostic.

---

## 3. The five surfaces — grounded shapes

Verified against the official Claude Code docs and the JSON schema at `https://json.schemastore.org/claude-code-settings.json` (the schema URL your existing `~/.claude/settings.json` already references).

### 3.1 Permissions

```json
{
  "permissions": {
    "allow":  ["Bash(npm run lint)", "Read(~/.zshrc)", "WebFetch", "mcp__context7__query-docs"],
    "deny":   ["Bash(curl *)", "Read(./.env)", "Read(./secrets/**)"],
    "ask":    [],
    "defaultMode": "default",
    "disableBypassPermissionsMode": "disable",
    "disableAutoMode": "disable",
    "additionalDirectories": []
  }
}
```

Rule grammar: bare tool name (`WebFetch`, `WebSearch`), MCP tool (`mcp__server__tool`), or scoped tool with arg pattern (`Bash(...)`, `Read(...)`, `Edit(...)`, `Write(...)`). Patterns use glob-style `*` and `**`.

`defaultMode` enum (per the schemastore.org JSON Schema, verified 2026-05-25): `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`, `delegate`, `dontAsk`. `disableBypassPermissionsMode` and `disableAutoMode` are both literal `"disable"` (set or omitted). `additionalDirectories` is an array of absolute paths surfaced to claude as additional working dirs.

### 3.2 apiKeyHelper

```json
{ "apiKeyHelper": "/Users/yoav/.claude/bin/get-anthropic-key.sh" }
```

A string path to an executable that prints the API key on stdout. Touches secrets, so the UI must mask the returned value by default.

### 3.3 Hooks

Three-level nested object. The JSON Schema (verified 2026-05-25) lists ~30 events. PR 2 must enumerate them from the schema, not hard-code a subset. Known events at time of plan: `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `Notification`, `UserPromptSubmit`, `UserPromptExpansion`, `Stop`, `StopFailure`, `PostToolBatch`, `SessionStart`, `SessionEnd`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`, `Elicitation`, `ElicitationResult`, `TeammateIdle`, `TaskCompleted`, `TaskCreated`, `Setup`, `InstructionsLoaded`, `CwdChanged`, `FileChanged`, `ConfigChange`, `WorktreeCreate`, `WorktreeRemove`.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "~/.claude/hooks/filter-test-output.sh" }]
      }
    ],
    "Notification": [
      {
        "matcher": "",
        "hooks": [{ "type": "command", "command": "osascript -e '...'" }]
      }
    ]
  }
}
```

Every command runs in a shell on every match. Highest blast radius surface in this plan.

### 3.4 Skills — `~/.claude/skills/<name>/SKILL.md`

```markdown
---
name: my-skill
description: What this skill does
allowed-tools: Read Grep
disable-model-invocation: false
---

Skill body in markdown.
```

One folder per skill. Glyph reads the folder list, parses the frontmatter, exposes the body.

### 3.5 Agents — `~/.claude/agents/<name>.md`

```markdown
---
name: code-reviewer
description: Reviews code for quality and best practices
tools: Read, Glob, Grep
model: sonnet
---

You are a code reviewer...
```

Flat file per agent (no surrounding folder). Same frontmatter-plus-body shape as skills, different fields.

---

## 4. Architecture (chosen approach — Option A, per-account aware)

One new Settings category, five sub-sections, in this order (low to high risk):

```
SettingsView
└── Claude Code  ← new top-level category
    ├── Permissions        ← per-account; sub-section header shows account picker
    ├── API Key Helper     ← per-account; same picker
    ├── Hooks              ← per-account; same picker; gated by one-time acknowledgement
    ├── Skills             ← user-level (~/.claude/skills/); no picker
    └── Agents             ← user-level (~/.claude/agents/); no picker
```

### 4.0 Account picker

Permissions / API Key Helper / Hooks are per-account. Each of those three sub-sections has an account dropdown at the top, populated from `accounts.json` and defaulting to the current `defaultAccountId`. Switching accounts re-reads the matching `accounts/<uuid>/settings.json` and re-renders the editor. The dropdown includes a small "this affects this account only" hint.

Skills / Agents do not show the picker — they're shared across all accounts.

### 4.1 Rust layer — read / parse / validate / write

New module: `src-tauri/src/claude_config/`

```
src-tauri/src/claude_config/
├── mod.rs           pub use, error type, path resolution helpers
├── settings.rs      load / save accounts/<uuid>/settings.json (atomic write, schema-tolerant)
├── permissions.rs   typed view over settings.permissions
├── hooks.rs         typed view over settings.hooks (event enum, matcher, command)
├── api_key_helper.rs path + "run it now" diagnostic
├── skills.rs        enumerate ~/.claude/skills/*, parse SKILL.md frontmatter + body
└── agents.rs        enumerate ~/.claude/agents/*.md, parse frontmatter + body
```

Path resolution uses the existing `account_dir_for(app, account_id)` helper in `lib.rs:4710` so the path-traversal guard already in place protects this module too. Skills/agents read from `~/.claude/skills/` and `~/.claude/agents/` via the same `home_dir(app)` shape used in `user_memory.rs:185`.

Key invariants the Rust layer enforces:
- **Atomic writes**. Write to `settings.json.tmp` then rename. No partial files ever.
- **Forward-compatible parse**. Unknown fields in settings.json round-trip untouched (use `serde_json::Value` for the unknown slice, typed structs for the known slice). Glyph must never strip fields it doesn't recognise.
- **Frontmatter parser**. Tolerant YAML parser that keeps body whitespace exactly as-is (no re-serialisation surprises). On save we re-emit frontmatter in a stable order, but if the file has unknown frontmatter keys we preserve them.
- **No silent rule mutation**. If the user typed `Bash(npm test:*)` we save `Bash(npm test:*)` verbatim. No "normalisation" passes.

Tauri commands surfaced (all prefixed `glyph_claude_config_` to match existing naming):
- `glyph_claude_config_load_settings(account_id) -> SettingsView`
- `glyph_claude_config_save_settings(account_id, view) -> ()`
- `glyph_claude_config_run_api_key_helper(account_id) -> { exit_code, stdout_masked, stderr, took_ms }`
- `glyph_claude_config_list_skills() -> Vec<SkillSummary>`
- `glyph_claude_config_load_skill(name) -> SkillContent`
- `glyph_claude_config_save_skill(name, frontmatter, body) -> ()`
- `glyph_claude_config_list_agents() -> Vec<AgentSummary>`
- `glyph_claude_config_load_agent(name) -> AgentContent`
- `glyph_claude_config_save_agent(name, frontmatter, body) -> ()`

### 4.2 React layer — five editors

New folder: `src/components/claudeConfig/`

```
src/components/claudeConfig/
├── ClaudeConfigCategory.tsx        wraps the 5 sub-sections, routes by sub-tab
├── PermissionsSection.tsx          allow / deny / ask row editors + grammar typeahead
├── ApiKeyHelperSection.tsx         path field + Browse + "Run it now" + masked result
├── HooksSection.tsx                event tabs + matcher/command rows + warning gate
├── SkillsSection.tsx               file list + frontmatter form + markdown body
├── AgentsSection.tsx               same shape as Skills with the agent frontmatter fields
└── shared/
    ├── FrontmatterForm.tsx         reusable typed form for YAML frontmatter
    ├── RuleRow.tsx                 one allow/deny/ask row with edit-in-place
    └── CommandRow.tsx              one hook command row with shell preview
```

Wired into `SettingsView.tsx` as a new `ClaudeCodeCategory` entry in the sidebar, slotted between **Composer** and **Diagnostics**.

### 4.3 Per-section UX (lazy-user lens, rule 10)

**Permissions** — three columns or three stacked panels for allow / deny / ask. Each row shows the rule as a chip. Click to edit, X to remove, "+ Add rule" at the bottom. The input field has a small typeahead listing the rule kinds (`Bash(...)`, `Read(...)`, `Edit(...)`, `Write(...)`, `WebFetch`, `WebSearch`, `mcp__...`). Below the lists, one toggle for `disableBypassPermissionsMode`. Empty state for each list: "No rules yet. Click + Add rule."

**API Key Helper** — single path text field with a Browse button (Tauri file picker). Below it: a **Run it now** button. Pressing it executes the script via the Rust layer and shows: exit code, time taken, stdout **masked by default** with a reveal-on-hold reveal-toggle, and stderr verbatim. If the path is empty, the section shows: "No helper configured. Claude Code will fall back to the ANTHROPIC_API_KEY environment variable." Cross-link to the Secrets Vault section (when that ships) sits at the bottom.

**Hooks** — first time the section is opened in a Glyph profile, the body is hidden behind a single panel:

> ⚠ Hooks run arbitrary shell commands on every matching event. A misconfigured hook can leak data, corrupt files, or break your shell.
>
> Only enable this if you understand the consequences.
>
> [ I understand, enable Hooks editor ]

After acknowledgement (stored in Glyph's own settings as `claudeCodeConfig.hooksAcknowledged: true`), the editor shows tabs for each event. Each tab lists matcher groups; each matcher row has a matcher pattern input and a list of command rows. Each command row shows the command in a monospace input with a tiny "preview" label that re-renders the shell-quoted form. No "Run hook now" button in v1 — you cannot fire a fake `PreToolUse` event from outside.

**Skills** — left column: file list (`name` from frontmatter + folder name fallback, `description` as the second line). Right column: a frontmatter form on top (typed inputs for `name`, `description`, comma-separated `allowed-tools`, toggle for `disable-model-invocation`) and a monospace text area below for the markdown body. Save button at the bottom; dirty indicator next to the file name in the list. Read-only badge on skills that came from plugins (under `~/.claude/plugins/...`) so the user can see them but can't accidentally clobber plugin-installed content.

**Agents** — same shape as Skills with fields `name`, `description`, `tools` (comma-separated), `model` (select: `inherit`, `opus`, `sonnet`, `haiku`).

### 4.4 Hook-acknowledgement state

A new boolean in Glyph's own settings (not Claude's), stored under `claudeCodeConfig.hooksAcknowledged` in Glyph's settings.json. Reset when the user clicks the "Reset all" button in Diagnostics.

---

## 5. PR sequencing (3 PRs, ship in order, each independently mergeable)

### PR 1 — Permissions + apiKeyHelper

Scope:
- Rust: `claude_config/{mod,settings,permissions,api_key_helper}.rs`, atomic write, schema-tolerant round-trip.
- React: `ClaudeConfigCategory`, `PermissionsSection`, `ApiKeyHelperSection`, shared `RuleRow`.
- New top-level Settings category wired in.
- Logs: `[glyph claude-config settings load|save|validate]`, `[glyph claude-config permissions add|remove|edit]`, `[glyph claude-config helper run]`.

Why first: lowest risk, highest day-to-day value, exercises the whole settings.json round-trip path before hooks need it.

### PR 2 — Hooks

Scope:
- Rust: `claude_config/hooks.rs` typed view, event enum, matcher and command types.
- React: `HooksSection`, `CommandRow`, the one-time acknowledgement gate, `claudeCodeConfig.hooksAcknowledged` in Glyph's own settings.
- i18n strings for the warning copy in both `en.ts` and `he.ts`.
- Logs: `[glyph claude-config hooks acknowledge|edit|save]`.

Why second: depends on PR 1's settings round-trip layer; ships behind a gate.

### PR 3 — Skills + Agents

Scope:
- Rust: `claude_config/{skills,agents}.rs`, YAML frontmatter parser-and-emitter that round-trips unknown keys.
- React: `SkillsSection`, `AgentsSection`, shared `FrontmatterForm`.
- Read-only badge for plugin-installed skills.
- Logs: `[glyph claude-config skills list|load|save]`, `[glyph claude-config agents list|load|save]`.

Why last: filesystem-heavy, no settings.json overlap, can land without blocking the higher-value PRs above.

---

## 6. Security (rule 13)

Threats this surface introduces or amplifies, and how each is handled:

- 🔴 **Hooks edit = arbitrary code execution under the user's account** the next time `claude` runs. Mitigation: one-time acknowledgement panel before the Hooks editor is reachable, plain-language warning in both languages, no "import hook from URL" affordances, no preset hook library inside Glyph in v1.
- 🔴 **apiKeyHelper script can be repointed to a script that exfiltrates the returned key.** Mitigation: the path field shows the resolved absolute path; the "Run it now" diagnostic shows stderr and exit code so a bad script is visible immediately; masked output by default. Out of scope: a managed picker that only allows scripts under a Glyph-trusted directory (v2 if real demand).
- 🟡 **Permission rule typos can over-broadly allow tools.** Mitigation: the rule grammar typeahead helps with shape, but Glyph does **not** auto-correct. We surface a small inline preview that re-renders the parsed rule kind so the user sees what they wrote.
- 🟡 **Plan-time secret leakage into transcripts.** apiKeyHelper output is masked in the UI; the Rust diagnostic only returns the stdout bytes to the renderer for the masked preview, never logs them, never writes them to disk. Logs use `[glyph claude-config helper run]` with `{ exit_code, took_ms }` only.
- 🟢 **Settings file corruption.** Atomic write to a sibling temp file then rename; never partial. If parse fails on load, Glyph shows the section in read-only mode with a "settings.json has a parse error at line N" banner and a link to open it externally.

---

## 7. Observability (rule 14)

Every meaningful action in this category emits a namespaced log on both sides.

Frontend (`console.info`):
- `[glyph claude-config category open] { tab: 'permissions' | 'helper' | 'hooks' | 'skills' | 'agents' }`
- `[glyph claude-config permissions add] { list, rule }`
- `[glyph claude-config permissions remove] { list, rule }`
- `[glyph claude-config permissions edit] { list, before, after }`
- `[glyph claude-config helper save] { hasPath, length }` (path length, never the path itself if it could contain secrets — though paths usually don't)
- `[glyph claude-config helper run] { exitCode, tookMs, stdoutBytes }`
- `[glyph claude-config hooks acknowledge]`
- `[glyph claude-config hooks edit] { event, matcherIndex, action }`
- `[glyph claude-config skills load] { name, frontmatterKeys, bodyBytes }`
- `[glyph claude-config skills save] { name, frontmatterKeys, bodyBytes }`
- `[glyph claude-config agents load|save] { ... }` same shape

Backend (`log::info!`, matching parity):
- `[claude-config settings load] { path, sizeBytes, parseOk }`
- `[claude-config settings save] { path, sizeBytes, atomicOk }`
- `[claude-config helper run] { exitCode, tookMs }` — never the returned key, never stderr verbatim if stderr exceeds a length cap.
- `[claude-config skills scan] { count, durationMs }`
- `[claude-config agents scan] { count, durationMs }`

The bar: when a user reports "Glyph wouldn't save my settings," the console + Rust log should let us point at the failing step within one paste.

---

## 8. Settings audit (rule 15)

This whole plan **is** a settings expansion. Two new persistent Glyph-side settings are introduced (in Glyph's own settings.json, not Claude's):

- `claudeCodeConfig.hooksAcknowledged: boolean` — default `false`. Tracks the one-time hook warning ack. Cleared by Diagnostics > Reset all.
- `claudeCodeConfig.lastTab: 'permissions' | 'helper' | 'hooks' | 'skills' | 'agents' | undefined` — restores the last sub-section the user was viewing.

Everything else (`permissions`, `apiKeyHelper`, `hooks`, skill files, agent files) is stored in Claude's own files, not Glyph's. The grouping and defaults match the order on screen (low risk to high risk).

---

## 9. UX details we won't ship without (rule 16)

- Empty states for every list (rules / hooks / skills / agents) say what to do in one sentence.
- Save buttons are disabled until there's a dirty change.
- File-list rows in Skills and Agents show a small dot when dirty.
- The Hooks warning panel is bilingual on day 1 (en + he, both with proper RTL).
- The "Run it now" result for apiKeyHelper shows the masked value with a press-and-hold reveal — never a permanent reveal toggle.
- Every section header has a one-line description of what the section does, in plain words, no jargon.

---

## 10. Open questions (verification before/during PR 1)

1. **Schema cross-check** (rule 1). Before locking the structured forms, fetch `https://json.schemastore.org/claude-code-settings.json` and confirm every field this plan touches (`permissions.{allow,deny,ask,disableBypassPermissionsMode}`, `apiKeyHelper`, `hooks` event enum). Update this plan if the schema disagrees with the docs.
2. **Hook events that are present in the schema but not yet listed here.** The docs name seven (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, `SessionStart`, `Notification`, `PermissionRequest`). If the schema has more, list them all in the UI; do not silently drop unknown events on save.
3. **MCP tool names in the permissions typeahead.** Source of truth for "what MCP tools exist right now" is the running `claude` process. v1 does not query that — the typeahead is a static list of rule **kinds**, not a live tool catalog. Worth confirming this is fine before PR 1.
4. **Plugin-installed skills** under `~/.claude/plugins/.../skills/`. Are these enumerated alongside `~/.claude/skills/*` with a read-only badge, or excluded entirely? Current plan: enumerate with badge. Confirm before PR 3.

---

## 11. Alternatives rejected

### Option B — Five separate top-level Settings categories

One sidebar entry per surface. Rejected: the Settings sidebar already carries Appearance, Typography, Layout, Composer, Themes, GitHub Accounts, Diagnostics. Five more entries crowds it, and the five surfaces are semantically siblings (all "Claude Code engine config"). Grouping reads better.

### Option C — Option A plus a raw-JSON toggle per section

Each settings.json-backed section gets a toggle that swaps the structured editor for a CodeMirror JSON view of that slice. Rejected for v1: two ways to edit the same thing creates sync bugs, and the structured forms cover every shape that currently exists. v2 worth revisiting once the form layer has stabilised and people start asking for an escape hatch.

---

## 12. What this plan does NOT change

- Claude Code's own read path. Glyph writes the same files Claude already reads.
- Glyph's existing Settings architecture (see `_plans/2026-05-16-glyph-settings.md`). This adds one new category; everything else stays.
- The Secrets Vault plan. apiKeyHelper here is the **path** to a helper script. The vault owns where secret values live.
- The GitHub management plan. That ships its own settings section and is unaffected.

---

## 13. Status checklist (filled in as PRs land)

- [ ] PR 1 — Permissions + apiKeyHelper
- [ ] PR 2 — Hooks (with one-time acknowledgement gate)
- [ ] PR 3 — Skills + Agents

When all three are merged, this plan flips from "drafted" to "shipped" in the header.
