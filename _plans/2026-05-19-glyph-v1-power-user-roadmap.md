---
project: Glyph
date: 2026-05-19
status: draft, post-council (awaiting Yoav decision)
authors: Yoav, Claude (Opus 4.7)
supersedes: nothing (extends 2026-05-13-glyph.md)
council: 5 advisors + 5 peer reviews + chairman synthesis (see verdict at end of file)
---

# Glyph v1.0: the power-user roadmap

## TL;DR

Glyph today is the *only* Claude Code surface with proper Hebrew RTL, and it already nails the bilingual-keyboard pain that nothing else solves. v1.0 expands that base into the tool tech-savvy senior engineers, staff/principals, indie founders, and AI/infra people pick on purpose — by being *visibly better than* the official Claude Code desktop on five specific axes: diffs, transparency, parallelism, extensibility, and trust. The plan is 8 phases over ~6 months solo, each phase ending in a release that gives at least one persona a "this is the best Claude Code tool I've used" moment.

## Why this plan exists

Yoav's brief: "Glyph should be a heaven for tech-savvys and high-level experienced developers. They should think it's the best Claude Code solution in history." Power users do not buy on features alone — they buy on *taste, speed, and respect for their time*. So every choice below is graded on:

1. Does this remove a friction the user actually feels every day?
2. Is the official Claude Code desktop missing or weak here?
3. Can a power user feel it within 30 seconds of opening the app?

## Research summary (May 2026)

Researched across Reddit, GitHub issues against `anthropics/claude-code`, dev blogs, Anthropic docs, Warp/Zed/Cursor/lazygit feature pages, and community tools. Confirmed gaps and wishes — each citation linked at the bottom:

**Confirmed gaps in the *official* Claude Code desktop** (the bar Glyph has to clear):
- No multi-window: forces parallel users to launch a second app instance, doubling memory. Open as GitHub issue #30154, called "table stakes UX." [^cc-multiwindow]
- Diff viewer is unified-view only, no split. No native LSP, no go-to-definition, no multi-cursor. Layout persistence and stability still rough. [^miraflow]
- No first-party conversation export. Transcripts trapped in `~/.claude/projects/*.jsonl`. Whole cottage industry of third-party extractors exists. [^claude-history] [^claude-conversation-extractor]
- Token/cost visibility weak — users get rate-limited mid-flow. Tools like `ccusage`, `Claude-Code-Usage-Monitor`, `SessionWatcher` exist *because* the built-in `/usage` command is per-session and the dollar figure is estimated. [^ccusage] [^cc-usage-monitor]
- Image paste with Ctrl+V silently fails on Windows. Drag-drop unreliable in WSL/remote. [^cc-image-9124]
- Background-task completion notifications missing or unreliable. No badge/dot when a long task finishes. Issues #20525, #21048, #30766, #45781. [^cc-bg-30766] [^cc-bg-45781]
- Sidebar session switcher forces single-session-at-a-time view. No live multi-session dashboard.

**Patterns power users love** (the bar Glyph has to *meet or beat*):
- **Per-line / per-hunk staging with one key** (lazygit: Space stages, `v` for line-select). [^lazygit]
- **Split diff with cross-file cursor and stable alignment under typing** (Zed split diffs, v0.224+). [^zed-split]
- **Block-based output** — each command + its output is one selectable, copyable, bookmarkable unit (Warp). [^warp]
- **Command palette** (Cmd+K) with fuzzy everything — actions, files, slash commands, history (Linear/Notion/Zed/VS Code).
- **Worktree isolation per session**, one click, with auto-archive on PR merge. [^cc-worktree-fa]
- **View modes**: Verbose / Normal / Summary, switchable mid-stream (Anthropic redesign). [^miraflow]
- **Side chat** — branch a sub-conversation off the main one without polluting the main thread (Anthropic redesign Cmd+;). [^miraflow]
- **Routines / scheduled prompts** with cron + GitHub event triggers. [^miraflow]
- **Activity dashboard** with contribution-graph stats (sessions, tokens, streaks, peak hours). [^miraflow]
- **Skills / Hooks / Subagents / MCP / Plugins** as the canonical extensibility stack. [^cc-powerguide]
- **CI watcher with auto-fix / auto-merge toggles**, surfaced in the UI. [^miraflow]
- **Code intelligence via LSP** — go-to-def, find-refs, error markers — used *during* the agent loop. [^codegraph]

## The five pillars

Every feature below maps to exactly one pillar. The pillars also map cleanly onto the four personas, so we can ship pillar-by-pillar without leaving any persona starved.

| Pillar | One-line promise | Who feels it hardest |
|---|---|---|
| **SEE EVERYTHING** | Nothing the agent does is opaque. Diffs, costs, tools, context — all visible, all inspectable. | Staff / principal engineers; senior backend devs |
| **GO FAST** | Every action is one chord away. Keyboard-first, mouse-optional. | Senior backend devs; AI/infra engineers |
| **SCALE OUT** | Run 6 agents in parallel without losing the thread. Worktrees, windows, dashboards. | Staff / principal engineers; indie founders |
| **BEND THE TOOL** | The agent is yours to shape. Skills, hooks, MCP, plugins, all visual. | AI/infra engineers; indie founders |
| **TRUST IT** | Logs you can paste, exports you own, audits you can defend. | Staff / principal engineers; senior backend devs |

## Feature inventory by pillar

This is the v1.0 catalog. Not all of it ships in any single phase — see the roadmap section. Items marked `✓` are already in Glyph today; the rest are the v1.0 build.

### Pillar 1 — SEE EVERYTHING

**Diff View (Glyph's "wow" feature, since Yoav explicitly named it)**
- Split *and* inline modes, toggle with `o`. Default to split.
- Word-level diff inside each changed line. Whitespace-only changes auto-collapsed.
- Per-hunk and per-line accept / reject / stage. `Space` = stage, `v` = line-select, `j/k` = next/prev hunk, `]f / [f` = next/prev file. Direct lazygit muscle memory.
- Stable alignment during edits (Zed-style block map; spacers with subtle checkerboard).
- Syntax highlighting matches the editor theme.
- File-tree pane on the left showing changed files with `+12 -3` counts. Filter by extension or path glob.
- Diff overview minimap on the right showing density of hunks.
- "Apply / Revert / Stage" buttons per hunk, plus three-way: original / agent's edit / final.
- Cross-file cursor (you can drag-select across two files in the split view).
- Diff history per session — every save the agent makes is a step you can rewind.
- Image diff for visual screenshots (PNG, JPG, SVG): overlay, side-by-side, or onion-skin.

**Cost & Usage HUD**
- Persistent status-bar elements: `tokens • $cost • rate-limit headroom • model`. Color-graded from green→amber→red.
- Click any element to expand: per-session, per-day, per-week, per-month rollups.
- Burn-rate alert: "at current pace you hit the 5-hr limit in ~14 min." Toast when projected to limit-out before a configurable threshold.
- Pre-prompt estimate: rough token/$ cost shown next to the Send button for the *next* turn, based on current context size.
- Subscription-aware: if the user is on Pro/Max, show the 5-hour-window progress bar; if API, show running $.
- Export usage CSV (per-session, per-day) for receipt/expensing.

**Verbose / Normal / Summary view modes**
- Cmd+O / Ctrl+O cycles. Switchable mid-stream without restarting the session.
- Verbose: every tool call, every argument, every result.
- Normal: tool calls collapsed by default, expandable; assistant text full.
- Summary: only assistant final answers + a "what happened" rollup of tool counts.
- Block-based output (Warp pattern): every tool call rendered as its own bordered, selectable block. Click → expand. Right-click → copy/bookmark/share. `⌘L` selects the current block.

**Tool-call inspector**
- Click any tool block → side panel with: input args (pretty JSON), output (text or rendered), duration, tokens used, retry status. Pin to keep open.
- Filter the timeline: "only Edits", "only Bash", "only errors", "only this file."
- Cost-per-tool rollup at end of session.

**Context inspector**
- Visualize the current context window: system prompt, CLAUDE.md, transcript, tool results, attached files, with byte/token counts.
- "What got compacted?" — diff between pre- and post-compact context.
- Highlight which CLAUDE.md / skill descriptions are currently loaded and burning budget.

**Live console (already mandated by feedback memory; surface it)**
- Bottom drawer with the live console.info / log::info! stream from frontend and backend.
- Namespaced filter chips (`[auth login]`, `[diff render]`, `[backend sync]`, ...).
- One-click "copy current console" → already-redacted dump for bug reports.

### Pillar 2 — GO FAST

**Command palette (Cmd+K)**
- Fuzzy across: actions, sessions, files in cwd, slash commands, MCP tools, skills, settings, recent prompts, theme toggles.
- `>` for actions, `@` for files, `#` for sessions, `/` for slash commands, `:` for settings — Linear-style scopes.
- Recent + frequency-weighted ranking.
- Hover preview pane (file content peek, action description).

**Quick switchers (sub-palettes)**
- `Cmd+P` files (anywhere in cwd).
- `Cmd+T` symbols (LSP-powered, see Pillar SEE EVERYTHING + Pillar SCALE OUT).
- `Cmd+\`` recent prompts.
- `Cmd+B` tabs / sessions.

**Configurable keybindings**
- Vim mode toggle (insert / normal / visual in the prompt and the diff viewer).
- Emacs-default fallback preset.
- All bindings remappable in Settings → Keybindings, with conflict warnings.
- Per-surface bindings (chat vs diff vs file tree).

**Repeatable last action (`.`)**
- After running a slash command or composing a prompt, `.` repeats it on the next session/file/selection.

**Prompt composer power features**
- `@` mentions: files, symbols, recent diffs, agents, MCP tools, *previous* sessions ("@session #12 step 4").
- Snippet expansion: `;todo` → fully expanded TODO template; user-defined.
- Multi-line edit by default. Cmd+Enter sends. Shift+Enter newline. Cmd+Shift+Enter interrupts-and-replaces (already shipped).
- Prompt history with up-arrow, fuzzy-searchable via `Cmd+\``.

### Pillar 3 — SCALE OUT

**Multi-window** (✓ partial: tabs work, but no second window)
- File → New Window opens a second main window backed by the same workspace store.
- Each window has its own session set; sessions are not duplicated across windows.
- Drag a tab out of the tab strip → it becomes its own window (browser pattern).

**Mission Control / dashboard**
- Cmd+0 (or click the app icon in the sidebar): an overview grid of *all* sessions across windows + worktrees.
- Per-session card: status (idle / running / awaiting input / errored), last assistant snippet, $ cost, age, tags.
- Kanban view: columns by status. Drag to reorder. Filter by tag / project.
- "Whose turn is it?" badge — bright when an agent is waiting on you.

**Worktrees as first-class citizens**
- Right-click a session → "Open in new worktree." Creates `<repo>/.claude/worktrees/<auto-name>/`, switches the session to it, registers the worktree.
- Worktree manager pane: list with branch / dirty / behind-main indicators. One-click archive when PR merges.
- `.worktreeinclude` support so gitignored config (.env etc.) lands in the worktree.
- Worktree status visible on every session tab as a colored dot.

**Session search**
- Cmd+Shift+F: full-text fuzzy search across *every* session ever, including transcripts, tool calls, file paths.
- Filters: session, model, project, date range, has-error, used-tool=X.
- Result rows show context lines + jump-to-message.
- Builds on Glyph's SQLite store, no external indexer needed.

**Session templates**
- Save current session config (model, permission mode, effort, attachments, opening prompt, hooks-enabled) as a template.
- New session from template (Cmd+N → pick template).
- Templates are JSON files under `~/.glyph/templates/`, easy to share via git.

**Routines (scheduled prompts)**
- A routine = prompt + project + trigger (cron / webhook / GitHub event).
- "Every weekday 9am, run /standup-summary on the main repo."
- Routines run in the background; results appear as new sessions with a `routine: <name>` tag.
- Daily limit display (matches the user's subscription tier from Pro/Max/etc., per [^miraflow]).
- Visual cron editor; no naked cron strings unless the user clicks "advanced."

**Background-task badges**
- App icon badge with count of completed background tasks awaiting your attention.
- Tab dot when a session has unread output.
- Native OS notification when a task completes (configurable; off by default per rule 15).

**CI watcher**
- Hook a session to a GitHub PR: panel shows live check status, failed-check logs, fix suggestions.
- Toggle: "auto-fix failing checks" (off by default, never on for `--bypass`).
- Toggle: "auto-merge when green" (off by default; large red banner when on).

### Pillar 4 — BEND THE TOOL

**Skills manager**
- Sidebar entry: Skills. Lists project skills (`.claude/skills/`) and personal skills (`~/.claude/skills/`).
- Each row: name, description, enable/disable toggle, char budget used, last-invoked.
- Click → split view: YAML frontmatter editor + body markdown editor + supporting files tree.
- "Test this skill" runner: invokes the skill in a sandbox session against a sample prompt.
- Char-budget meter (global): how many skills are competing for the 16k / 2%-of-context budget.

**Hooks editor**
- Visual rule builder for `PreToolUse`, `PostToolUse`, `Stop`, `SubagentStop`, `SessionStart`.
- Per-rule: matcher (tool name / file glob), condition (regex / exit code), action (shell command / block with message).
- "Dry-run this hook" against the last N tool calls.
- Live YAML preview for vimheads who want to copy/edit raw.

**MCP server manager**
- List installed servers with status (running / disabled / errored).
- Add new server: stdio command or SSE URL, with environment variables in a secret-stored vault (OS keychain).
- Health-check button per server.
- Tools-exposed inspector: see what each server actually offers, with input schema.
- Marketplace tab: curated list of community MCP servers with signed-publisher badges. Install button writes to `claude mcp add`.

**Subagent registry**
- List subagents in `.claude/agents/`. Click to edit. Visualize when each was last called and from where.
- "Watch a subagent run" — when the main session invokes it, a side panel streams its work and final response.
- Agent-team visualization: lead + members, who's talking to whom, in a force-directed graph for active team sessions.

**Slash command builder**
- Form-based: name, description, args schema, body markdown. Or raw markdown for power users.
- Save to project (`.claude/skills/`) or personal (`~/.claude/skills/`).
- Test runner — invoke with sample args, see expected expansion.

**Plugin marketplace (post-v1, flagged here for vision)**
- Curated list. Each plugin is a bundle of skills, hooks, agents, slash commands.
- Install button writes to a versioned manifest. Uninstall is one click and reversible.
- Signed-publisher badge. Code review before listing.
- Local plugins (file:// or git URL) supported, with a giant red "unverified" warning.

### Pillar 5 — TRUST IT

**One-click export**
- Per-session: Markdown, JSON, HTML, PDF. Includes attachments, optionally redacted.
- Whole-workspace export: ZIP with every session + transcripts + attachments.
- Export presets: "share with teammate" (redacted), "bug report" (redacted + console logs), "raw" (everything).

**Conversation search & archive** (covered in Pillar 3 partially; trust angle here)
- Stars / bookmarks inside messages and tool blocks. Searchable.
- "Replay this session step-by-step" — slider through the agent's actions to teach/debug.
- Side chat (Cmd+;): branch a clarifying conversation off the current point, without polluting the main thread.

**Bypass-mode audit trail** (already partially shipped per the master plan, but elevate to a real surface)
- Every tool call executed under BypassPermissions is logged with timestamp, tool, args summary, file paths.
- Audit log viewer with date filter and export.
- Banner stays visible the entire time Bypass is on, with a "review last 10 actions" button.

**Log redaction & bug-report bundler**
- Cmd+Shift+R: open bug report bundler. Includes: last N console lines (auto-redacted), session metadata (no transcripts unless opted in), system info.
- Preview before submit/copy.
- One-click GitHub issue draft with redacted bundle attached.

**Identity isolation** (already shipped per master plan)
- Multi-account: separate `claude login` state per workspace. Surface which identity is active at the top of every window.

**Network sandbox** (post-v1, flag here)
- Per-session network policy (allowlist / blocklist) for tool-initiated HTTP. Defends against malicious MCP servers.
- "What did this session reach out to?" log.

### Cross-cutting: UI/UX principles (rules 5, 16)

- Hebrew RTL throughout (✓ shipped; do not regress).
- Per-line `dir` detection — never one direction for a whole block (per feedback memory).
- Density modes (compact / cozy / comfy) with a settings audit per rule 15.
- A single context-menu shell (✓ shipped per feedback memory) — every new menu routes through `openContextMenuAt`.
- Lockstep CSS+Rust animations for window-growing panels (per feedback memory).
- Type-conscious: a system font stack pairing Hebrew + Latin (Heebo + Inter or similar), with user override.
- No glassy AI gradient look. Geometric, restrained, code-aware. Look at Linear / Raycast / Zed / Vercel for the *feeling* — not their exact aesthetic.

## Three roadmap alternatives

Per rule 4. Each option is real; the recommendation is at the end.

### Option A — "Wide & Steady" (recommended)

Ship one pillar at a time, finishing each before moving on. Eight phases over ~24 weeks. Every phase ends in a public release that gives at least one persona a "this is best-in-class" moment.

| Phase | Weeks | Pillar | Headline ship |
|---|---|---|---|
| **P1 — Diff Excellence** | 1–4 | SEE EVERYTHING | Split+inline diff viewer, word-level diff, lazygit-keyed hunk/line stage, syntax highlighting, image diff for screenshots. *This is the "best Claude Code tool in history" moment for senior backend devs.* |
| **P2 — Command Palette + Keyboard** | 5–6 | GO FAST | Cmd+K palette with scopes, quick switchers, vim mode in chat + diff, remappable keybindings. |
| **P3 — Cost HUD + View Modes + Inspector** | 7–9 | SEE EVERYTHING | Status-bar HUD, burn-rate alerts, verbose/normal/summary, tool-call inspector, context inspector, live console drawer. |
| **P4 — Mission Control + Worktrees** | 10–13 | SCALE OUT | Multi-window, dashboard/kanban, worktree manager, session search, session templates. *Killer feature for staff/principal personas.* |
| **P5 — Skills / Hooks / MCP UIs** | 14–16 | BEND THE TOOL | Skills manager, hooks editor, MCP server manager + curated marketplace. *Killer feature for AI/infra engineers.* |
| **P6 — Routines + Background + CI Watcher** | 17–19 | SCALE OUT | Cron / webhook / GitHub-triggered routines, completion badges, CI watcher with auto-fix toggle. |
| **P7 — Exports + Archive + Side Chat + Audit** | 20–22 | TRUST IT | One-click exports (MD/JSON/HTML/PDF), side chat, bookmark/star, replay, bypass audit viewer, bug-report bundler. |
| **P8 — Code Intelligence + Preview + Onboarding** | 23–24 | SEE / GO / TRUST | LSP integration (rust-analyzer, ts, pyright, gopls), go-to-def, find-refs, embedded preview pane (HTML/PDF/images/live server), onboarding tour. |

**Pros**: predictable cadence; each phase is a complete win for at least one persona; risk is bounded per phase; reviewable in stages.
**Cons**: AI/infra and staff personas wait until P4–P5 for *their* killer features. Indie founders get full value latest (Routines = P6).
**Stall risk**: low-to-medium per phase; total risk medium given solo + 24 weeks.

### Option B — "Killer Feature Sprint"

Pack the three features that most define "best Claude Code tool" into a 6-week opening: **Diff viewer + Cost HUD + Command Palette**. Public release as Glyph 1.0-RC. Then everything else as 1.1 / 1.2 / 1.3 over the next 18 weeks.

| Phase | Weeks | Ships |
|---|---|---|
| **1.0-RC** | 1–6 | Diff, Cost HUD, Command Palette, View modes, Tool inspector |
| **1.1** | 7–10 | Multi-window + Mission Control + Worktrees + Session search |
| **1.2** | 11–14 | Skills / Hooks / MCP managers |
| **1.3** | 15–18 | Routines + CI watcher + Background badges |
| **1.4** | 19–22 | Exports + Side chat + Replay + Audit |
| **1.5** | 23–24 | LSP + Preview + Onboarding |

**Pros**: fastest "wow." Press / Reddit story is sharp ("Glyph 1.0 = the diff/cost/palette nobody else has"). Lots of feedback before the heavier phases.
**Cons**: the 1.0-RC is *unbalanced* — great for one persona, weak for others. Multi-window absence in 1.0 will be the #1 user complaint based on issue #30154. Three big features in 6 weeks solo is aggressive.
**Stall risk**: medium-high in weeks 1–6 (three flagships at once). Lower afterwards.

### Option C — "Agent-First"

Lead with the *bleeding edge* story: parallelism + agent orchestration + routines. Treat Glyph as the orchestration dashboard for power users running 6–10 agents. Diffs and code intel come *after* the orchestration story is established.

| Phase | Weeks | Ships |
|---|---|---|
| **1.0** | 1–6 | Multi-window + Mission Control + Worktrees + Session search |
| **1.1** | 7–10 | Routines + Background badges + CI watcher |
| **1.2** | 11–14 | Skills / Hooks / MCP managers + Subagent registry |
| **1.3** | 15–18 | Diff Excellence (split + word-level + lazygit-keyed) |
| **1.4** | 19–22 | Cost HUD + View modes + Inspector |
| **1.5** | 23–24 | Exports + Side chat + LSP + Preview |

**Pros**: positions Glyph against the "AI agent IDE" wave (Warp Oz, Anthropic Agent Teams). Strong story for the staff/principal + AI/infra cohort.
**Cons**: diffs — Yoav's *explicit* example feature — wait until phase 4. Senior backend devs (the most numerous of the four personas) get their killer feature very late. Risk: another tool ships great agent orchestration first and Glyph's lead evaporates.
**Stall risk**: medium-high — orchestration is the hardest backend work (worktrees, background processes, cron, webhooks).

### Recommendation

**Option A (Wide & Steady).**

Three reasons:

1. **Yoav named "clear diffs" as the bar.** That's the senior-backend persona telling us out loud what they want. Option A puts it in phase 1, where it lands while the project still has full attention budget. Option C buries it for 4 months.
2. **The personas aren't equally sized.** Senior backend / full-stack is the broadest cohort; staff/principal is small but loud; indie founders are price-sensitive but visible; AI/infra are the smallest but the most influential reviewers. Option A serves *senior backend first*, which is the widest entry-funnel for adoption.
3. **Solo + 24 weeks + full feature load is already stretched.** Option A's phase-at-a-time pacing matches Yoav's existing master plan cadence (`2026-05-13-glyph.md` ran 5 phases over 16 weeks for v0.1; v1.0 is a comparable shape). Options B and C compress too much into the first phase, which historically is where solo projects stall (per the master plan's risk #1).

If priorities shift later, the option pivots cheaply: phases in A are mostly independent backbones, so reordering is at most 1–2 weeks of integration work.

## Detailed phase plans

### Phase 1 — Diff Excellence (weeks 1–4)

**What ships**: a diff viewer that senior backend devs immediately rank above the official Claude Code, Cursor's inline-only view, and JetBrains' (when used for AI patches). Specifically:

- **Split + inline modes**, default split. `o` toggles.
- **Word-level diff** inside each line. Whitespace-only changes collapse with a "show whitespace" affordance.
- **Per-hunk and per-line stage / accept / reject**. Bindings: `Space` stage, `r` revert, `a` accept, `v` line-select mode, `j/k` next/prev hunk, `]f / [f` next/prev file. *Direct lazygit muscle memory wins users on day one.*
- **Stable alignment under typing**. Block-map architecture (Zed-style) keeps the two sides synchronized when the user edits inline.
- **Syntax highlighting** matching the editor theme; tree-sitter where available.
- **Changed-files pane** on the left with `+/-` counts, filter by extension/path glob, sort by churn.
- **Minimap on the right** showing hunk density and current viewport.
- **Image diff** for screenshots / SVG / PNG / JPG: overlay, side-by-side, onion-skin.
- **Diff history per session** — every save the agent made is a step you can rewind with `[h / ]h`.

**Architecture sketch** (anchored on Glyph's existing Tauri + React + xterm + sqlite spine):

- Backend (Rust): a `diff_state` per session holding the (filepath → [ChangedHunk]) map, derived from streaming the agent's `Edit` / `Write` tool calls. Persisted to SQLite alongside the transcript.
- Frontend (React): a `DiffView.tsx` component using a virtualized two-pane editor (CodeMirror 6 with custom decorations, or Monaco's diff editor as a fallback). Tree-sitter via web-tree-sitter for highlighting.
- The chat side keeps a "diff for turn N" affordance — click to jump the diff viewer to that turn's snapshot.

**UI sketch**:

```
┌────────────────────────────────────────────────────────────────────────────────────┐
│  Glyph — work/project-x — feature/refactor-auth (worktree)             [⊟] [×]    │
├────────────┬───────────────────────────────────────────────────────────┬───────────┤
│ files      │  src/auth/login.ts                                        │ minimap   │
│  +21 -8    │  ┌─ before ──────────────┬─ after ─────────────────────┐  │   ▓       │
│            │  │ 12  const u = await   │ 12  const u = await         │  │   ▓       │
│ ✓ login.ts │  │ 13    findUser(email) │ 13    findUserByEmail(email)│  │           │
│   +12 -4   │  │ 14  if (!u) throw new │ 14  if (!u) throw new       │  │   ▒       │
│            │  │ 15    Error('no')     │ 15    AuthError('no user')  │  │           │
│ ✓ users.ts │  │                       │                             │  │           │
│   +9 -4    │  └───────────────────────┴─────────────────────────────┘  │           │
│            │  [accept hunk]  [revert]  [next ▼]   3 of 7 hunks         │           │
│ search ▢   │                                                           │           │
└────────────┴───────────────────────────────────────────────────────────┴───────────┘
   Space stage · v line-select · j/k hunk · ]f next file · o toggle split/inline
```

**Observability** (rule 14): namespaced logs at every meaningful step. `console.info('[diff render] hunk', { file, hunkId, kind })`, `console.info('[diff stage]', { file, hunkId, mode })`, `log::info!('[diff persist]', ...)`. The live console drawer (Pillar 1) shows them in real time.

**Settings audit** (rule 15): default view (split/inline), default whitespace-collapse on/off, default theme, vim-mode in diff, hunk-color overrides for color-blind users (Settings → Diff group).

### Phase 2 — Command Palette + Keyboard (weeks 5–6)

- **Cmd+K palette** with scoped prefixes (`>` actions, `@` files, `#` sessions, `/` slash, `:` settings).
- **Quick switchers** Cmd+P (files), Cmd+T (symbols, stub for P8 LSP), Cmd+B (tabs), Cmd+\` (prompt history).
- **Vim mode** in chat + diff. Insert / normal / visual / select.
- **Remappable keybindings** with conflict warnings in Settings → Keybindings.
- **`.`** repeats the last action where it makes sense.
- **Snippet expansion** in the prompt composer.

**Architecture**: a single `commandRegistry` on the frontend, populated by each feature that exposes commands. Frontend-only, no backend changes.

### Phase 3 — Cost HUD + View Modes + Inspector (weeks 7–9)

- **Status-bar HUD** with tokens / $ / rate-limit headroom / model. Color-graded. Click-to-expand panels.
- **Burn-rate alerts** with configurable thresholds.
- **Pre-prompt cost estimate** next to Send.
- **Verbose / Normal / Summary** view modes (Cmd+O cycles).
- **Block-based output**: every tool call rendered as a selectable block (Warp pattern). `⌘L` selects current block.
- **Tool-call inspector** side panel.
- **Context inspector** showing what's in the context window with byte/token counts.
- **Live console drawer** with namespaced filter chips + copy-redacted button.

**Architecture**: token + cost data is already coming from the SDK's `result` message (per master plan). Aggregation lives in a new `usage_store` on the backend, persisted in SQLite for historical views.

### Phase 4 — Mission Control + Worktrees (weeks 10–13)

- **Multi-window** via Tauri's native multi-window. Each window shares the workspace SQLite store but has its own session set.
- **Drag-tab-out** to spawn a new window (browser pattern).
- **Mission Control** view (Cmd+0): grid + kanban of every session.
- **Worktree manager** with one-click create, archive, status indicators.
- **Session search** (Cmd+Shift+F): full-text across SQLite, including transcripts and tool args.
- **Session templates** saved as JSON in `~/.glyph/templates/`.

**Architecture**: new `worktree_manager` Rust module wraps `git worktree add/remove/list`. New `window_manager` that opens additional Tauri windows from a stored layout. Search uses SQLite FTS5 — already a free SQLite feature, no external indexer.

### Phase 5 — Skills / Hooks / MCP UIs (weeks 14–16)

- **Skills manager** pane (browse / enable / edit YAML + body / test-run / char-budget meter).
- **Hooks editor** with visual rule builder + raw YAML preview + dry-run runner.
- **MCP server manager** with add (stdio/SSE), health-check, tools inspector, OS-keychain secret vault.
- **Subagent registry** with live "watch this agent run" panel.
- **Slash command builder** (form-based + raw markdown).

**Architecture**: these are all frontend-heavy views on top of files in `.claude/` and `~/.claude/`. The Rust backend gets a `dotclaude_io` module for safe reading/writing of those files (with locking and atomic writes).

### Phase 6 — Routines + Background + CI Watcher (weeks 17–19)

- **Routines** with cron / webhook / GitHub-event triggers. Visual cron editor.
- **Background queue** with completion badges (app icon, tab dot, OS notification).
- **CI watcher** with auto-fix and auto-merge toggles (both off by default, banner when on).

**Architecture**: a new background-task service on the Rust side (tokio task pool) with persistent queue in SQLite. Cron via `tokio-cron-scheduler`. Webhook listener with localhost-bound HTTP server, token-authenticated. GitHub events via long-poll on the `gh` CLI, no GitHub App required for v1.0.

### Phase 7 — Exports + Archive + Side Chat + Audit (weeks 20–22)

- **Exports** (MD/JSON/HTML/PDF) with presets (share / bug / raw).
- **Side chat** (Cmd+;) branching with main-thread isolation.
- **Bookmark/star** + **Replay** session.
- **Bypass audit** viewer + bug-report bundler (Cmd+Shift+R).

### Phase 8 — Code Intelligence + Preview + Onboarding (weeks 23–24)

- **LSP** integration. Bundled: rust-analyzer (where available), typescript-language-server, pyright, gopls. Auto-detect, user-overridable.
- **Go-to-definition**, **find-references**, **inline error markers**, **symbol search** (Cmd+T).
- **Embedded preview**: HTML/PDF/SVG/images/MD; live server launcher; mini-browser via Tauri webview2.
- **Onboarding tour** — interactive 5-minute walkthrough on first launch, dismissable.

## Security & safety (rule 13)

This is additive to the master plan's security section.

- **Hooks editor**: dry-run a hook in a sandboxed shell with a 5-second timeout; refuse rules that would block themselves (Stop hook recursion check).
- **MCP marketplace**: signed-publisher badge based on a curated YAML manifest in the Glyph repo. Community submissions go through code review. Local/git plugins display a giant red banner.
- **Routines**: schedule-triggered routines cannot run with BypassPermissions. Webhook listener binds 127.0.0.1 only, token-auth required, token rotated per Glyph install.
- **CI watcher auto-merge**: off by default, never enabled when BypassPermissions is on. Audit log entry for every auto-merge.
- **Export redaction**: presets strip absolute file paths to project-relative, redact env values, replace home-dir mentions with `~`, drop API-key-shaped strings. Preview-before-export is mandatory.
- **Network sandbox** (post-v1): per-session allowlist/blocklist for tool HTTP. Default-deny modes for sensitive workspaces.
- **Background tasks**: every routine and CI watcher action is in the bypass-audit log even when bypass is off, because they run unattended.

## Observability (rule 14)

Every feature ships with namespaced `console.info` (frontend) and `log::info!` (backend) at: dispatch, branch, backend call, render. Tags this v1.0 introduces:

- `[diff render]`, `[diff stage]`, `[diff persist]`, `[diff history]`
- `[palette open]`, `[palette select]`, `[keymap remap]`, `[vim mode]`
- `[usage hud]`, `[usage burnrate]`, `[usage estimate]`, `[view mode]`, `[block select]`
- `[mission control]`, `[worktree create/archive/status]`, `[window spawn]`, `[search query]`
- `[skill load/test]`, `[hook fire/dry-run]`, `[mcp add/health/exec]`, `[subagent watch]`
- `[routine schedule/fire]`, `[bg task enqueue/complete]`, `[ci poll/fix/merge]`
- `[export start/preset/done]`, `[side chat branch]`, `[audit append]`, `[bundle bug-report]`
- `[lsp init/jump/refs]`, `[preview load]`, `[onboarding step]`

The live console drawer (Phase 3) is the surface that makes these legible. Every plan section that introduces a feature must list its tags in its observability sub-section.

## Settings audit (rule 15)

Every feature has a Settings entry. Groups (in nav order):

- **General**: language, density (compact/cozy/comfy), telemetry (opt-in).
- **Appearance**: theme, font pairing, density per-surface, color-blind palette overrides.
- **Keyboard**: vim mode (chat / diff / both / off), keybindings remapper, leader key.
- **Diff**: default split/inline, word-level on/off, whitespace-collapse, hunk colors.
- **Cost & Usage**: burn-rate alert threshold, pre-prompt estimate on/off, subscription mode.
- **View Modes**: default mode, block-borders on/off, tool inspector position.
- **Sessions & Workspaces**: default model, default permission mode, worktree location, session template defaults.
- **Skills / Hooks / MCP**: char budget override, MCP secrets vault unlock, hook dry-run timeout.
- **Routines**: timezone, default trigger type, daily limit display, webhook port.
- **Notifications**: app badge, tab dot, OS notification on/per-event toggles.
- **Privacy & Exports**: default export preset, redaction rules, audit-log retention.
- **Code Intelligence**: enabled LSPs, custom LSP paths.
- **Advanced**: bypass-audit retention, log levels, network sandbox rules.

Defaults follow rule 10 (lazy user): everything off-by-default that could surprise; safe behaviors on-by-default; one obvious knob over three clever ones.

## UI/UX principles (rules 5, 16)

- **No glassy AI gradient look.** Geometric, restrained.
- **Single typography vocabulary**: one display font for headings (Inter or similar), one body font that handles Hebrew + Latin (Heebo or Rubik + Inter), one mono font (JetBrains Mono / Berkeley Mono).
- **Density** ladder: compact / cozy / comfy. Default cozy.
- **Color** restraint: a single accent. Status colors only at the status bar / banners.
- **Animation**: 120–200 ms, ease-out, no bouncy springs.
- **Empty states** with one concrete next-action, not a blank screen.
- **Hebrew per-line direction** detection (per feedback memory).

## Costs (rule 8, verified May 2026)

This is additive to the master plan's cost section. The features here add no recurring spend Glyph itself pays.

- **LSP servers**: free (rust-analyzer, typescript-language-server, pyright, gopls all OSS).
- **Preview pane**: free (Tauri's bundled WebView2 / WKWebView).
- **GitHub event polling** (CI watcher v1.0): uses the user's `gh` CLI on their machine. Free. GitHub App route (post-v1) would cost time, not money.
- **Webhook listener**: localhost only. Free.
- **Routines on Anthropic side**: count against the user's Pro/Max/Team quota per [^miraflow]. Display the daily-limit cap in the routine UI so users see the cost. Verified May 2026: Pro 5/day, Max 15/day, Team/Enterprise 25/day; check at release time as Anthropic adjusts these.
- **Telemetry** (if turned on): would cost Glyph hosting. v1.0 keeps telemetry opt-in and minimal; a Sentry free tier or self-hosted Plausible would handle it for < $20/mo if we even turn it on.

## Risks & open questions

1. **Solo + 24 weeks is a long runway.** Master plan flagged this at month 4. v1.0 spans month 6. Strongly recommended: at the end of P3 (Cost HUD), pause for a community release and feedback before P4 onward. Real users beat further planning.
2. **Anthropic ships a feature first.** They added Routines and Mission Control to the official desktop already; they will keep moving. Glyph's edge isn't being first — it's being *more polished, more transparent, Hebrew-correct, and OSS*. Lean into that, don't compete on speed.
3. **Diff viewer engineering is hard.** Stable alignment under typing is the part that breaks most clones. Plan for 4 weeks in P1 and *do not skip the block-map architecture* even if it feels like over-engineering.
4. **MCP marketplace governance.** Curated lists need a maintainer. Spinning one up before launching the marketplace surface (P5) is mandatory. Defer the marketplace to post-v1 if maintainer bandwidth isn't there.
5. **LSP integration may be heavier than 2 weeks.** Multi-language LSP coordination on Windows in particular is fiddly. Acceptable fallback in P8: ship rust-analyzer + typescript only, defer pyright/gopls to v1.1.
6. **Trademark / legal posture for v1.0 release.** Per master plan, the lawyer consult is still recommended pre-public-release. With v1.0 this matters more, not less, given the feature surface looks like an "IDE."
7. **Tauri webview-based preview pane on Windows**: WebView2 has subtle differences from WKWebView; needs Phase 0-style spike before P8 to confirm dev-server preview works.
8. **Open question for Yoav**: do we want a paid tier ever, or stay 100% free? If ever paid, decide *before* P5 because the MCP marketplace shape changes if there's a "Glyph Pro" tier in the future.

## Next steps (in order)

1. **Council pass** on this plan (rule 11). I'd recommend running it through `llm-council` to pressure-test pillar prioritization, the Option A vs B vs C call, and the 24-week solo runway in particular.
2. **Yoav green-light or revisions** on the recommendation.
3. **Phase 1 detailed spec** in a separate plan file (`2026-05-26-glyph-phase1-diff-excellence.md` or similar) before any code.
4. **Bug-report bundler** (Phase 7 feature) could pull forward to *now*, because it'd help shake down v0.x as the codebase grows. Worth considering as a Phase-0 pull-in.

## Decision log

1. Scope: **big v1.0 roadmap** (Yoav's pick from the scoping question).
2. Target personas: **all four** (senior backend, staff/principal, indie founders, AI/infra) per Yoav's pick.
3. Pillar framing: **SEE EVERYTHING / GO FAST / SCALE OUT / BEND THE TOOL / TRUST IT** — drafted in this plan, awaiting council.
4. Roadmap option: **Option A (Wide & Steady), 8 phases, ~24 weeks** — drafted recommendation, awaiting Yoav + council.
5. Phase 1 headline: **Diff Excellence** — Yoav's explicit cue ("clear diffs").

## Sources

- [GitHub: Multi-window feature request #30154](https://github.com/anthropics/claude-code/issues/30154)
- [GitHub: Background-task notification dot #30766](https://github.com/anthropics/claude-code/issues/30766)
- [GitHub: BackgroundTasksIdle event #45781](https://github.com/anthropics/claude-code/issues/45781)
- [GitHub: Image paste Ctrl+V Windows #9124](https://github.com/anthropics/claude-code/issues/9124)
- [Miraflow: Claude Code Desktop Redesign — Parallel Sessions, Routines, Workspace](https://miraflow.ai/blog/claude-code-desktop-redesign-parallel-sessions-routines-workspace-guide)
- [Nimbalyst: Best Claude Code GUI in 2026](https://nimbalyst.com/blog/best-claude-code-gui-tools-2026/)
- [DEV.to: Complete Claude Code Power User Guide (slash, hooks, skills, MCP)](https://dev.to/numbpill3d/the-complete-claude-code-power-user-guide-slash-commands-hooks-skills-more-6ep)
- [alexop.dev: Understanding Claude Code's Full Stack — MCP, Skills, Subagents, Hooks](https://alexop.dev/posts/understanding-claude-code-full-stack/)
- [Zed Blog: Split Diffs](https://zed.dev/blog/split-diffs)
- [JetBrains: Diff Viewer documentation](https://www.jetbrains.com/help/idea/differences-viewer.html)
- [lazygit: keybindings docs](https://github.com/jesseduffield/lazygit/blob/master/docs/keybindings/Keybindings_en.md)
- [Warp: agentic dev environment](https://www.warp.dev/)
- [Claude Code Worktrees Guide 2026 (Claude Directory)](https://www.claudedirectory.org/blog/claude-code-worktrees-guide)
- [ccusage on GitHub](https://github.com/ryoppippi/ccusage)
- [Claude-Code-Usage-Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor)
- [claude-history (fuzzy search Claude Code history)](https://github.com/raine/claude-history)
- [claude-conversation-extractor](https://github.com/ZeroSumQuant/claude-conversation-extractor)
- [codegraph: pre-indexed code knowledge graph](https://github.com/colbymchenry/codegraph)

[^cc-multiwindow]: GitHub Issue #30154 — "FEATURE: Multi-window support in Claude Code Desktop." Cited as "table stakes UX" by issue author; current workaround `open -n -a "Claude"` flagged for doubled memory.
[^miraflow]: Miraflow Claude Code Desktop Redesign feature inventory — exhaustive list of the official desktop's features and explicit limitations (no multi-window, unified-only diff, no LSP, layout persistence issues).
[^cc-image-9124]: GitHub Issue #9124 — Ctrl+V image paste silently fails on Windows.
[^cc-bg-30766]: GitHub Issue #30766 — request for notification badge on background-task completion.
[^cc-bg-45781]: GitHub Issue #45781 — BackgroundTasksIdle notification event request.
[^claude-history]: `raine/claude-history` — fuzzy-search Claude Code conversation history; built because no native search exists.
[^claude-conversation-extractor]: `ZeroSumQuant/claude-conversation-extractor` — extracts JSONL transcripts to markdown; built because no native export exists.
[^ccusage]: `ryoppippi/ccusage` — analyze coding-agent CLI token usage from local data.
[^cc-usage-monitor]: `Maciek-roboblog/Claude-Code-Usage-Monitor` — real-time terminal monitor with burn-rate predictions.
[^lazygit]: lazygit keybindings — Space stage, `v` line-select, single-key flow inspires Glyph's diff key map.
[^zed-split]: Zed Split Diffs v0.224+ — split diff with cross-file cursor and stable alignment under typing.
[^warp]: Warp's block-based output — each command + output as a selectable unit, inspiring Glyph's block view in verbose mode.
[^cc-worktree-fa]: Claude Code Worktrees Guide 2026 — `--worktree` flag and the senior-engineer pattern of 4–8 concurrent worktrees per developer.
[^cc-powerguide]: DEV.to "Complete Claude Code Power User Guide" — exhaustive treatment of slash commands, hooks, skills, subagents, MCP, plugins.
[^codegraph]: codegraph — pre-indexed code knowledge graph for AI coding tools; precedent for the Glyph LSP/symbol layer.

---

# COUNCIL VERDICT (2026-05-19)

Ran the plan above through the LLM Council per rule 11. Five advisors (Contrarian, First Principles, Expansionist, Outsider, Executor) responded independently, then five anonymized peer reviews, then chairman synthesis. The verdict materially changes the recommendation. **Yoav has not yet decided whether to accept or override.**

## Where the council agrees (high-confidence signals)

1. **Phase 1 = Diff Excellence is a trap.** Five different lenses converged. Solo dev can't beat Cursor/JetBrains/Zed at their core competency. First impressions are load-bearing: 80% diff → filed as "the worse diff tool" forever. The "Zed block-map architecture" sketch is vapor for a solo 4-week timeline (Zed has a team and still ships diff bugs).
2. **24 weeks is fiction.** v0.x is already a maintenance bomb. Realistic budget is ~12–14 working weeks of new features inside a 24-week wall clock.
3. **The real wedge is not diffs. It's Hebrew RTL + Windows + multi-account isolation + multi-session/multi-worktree orchestration.** That's defensible; diffs/palette/cost HUD are commodities.
4. **Cost HUD is the highest-ROI feature in the plan and it's buried.** It's half a day of UI on top of token data the SDK already streams. Should ship near-first.
5. **Trust + distribution are v1.0 blockers, not v1.1 polish.** Code signing (Windows EV cert), signed auto-update, crash recovery, telemetry-with-consent, error reporting. Tech-savvy seniors will not paste an Anthropic key into an unsigned .exe from a solo dev's GitHub. Best diff dies at SmartScreen warning.
6. **Anthropic is the existential risk that wasn't priced.** They ship a first-party desktop client, large parts of the pillar map collapse. Every phase needs a "what does Anthropic shipping X kill" column.
7. **Four personas is a refusal to choose.** A solo roadmap aimed at all four ships nothing for anyone. The wedge implicitly picks one — make that pick explicit.

## Where the council clashes

- **Option B vs reframed Option C.** Contrarian + Executor → B (Diff + Cost HUD + Palette as fast RC). First Principles + Expansionist → reframed C (orchestration is the headline, diffs are "good enough" table stakes). Both reject Option A. Both reject Diff-as-opener.
- **Is B even achievable in 4–6 weeks solo?** Executor's 4-week RC is "concrete to a fault" — assumes zero v0.x bug load, zero onboarding work, zero update/crash infra. Honest number for a real B is closer to 8–10 weeks.
- **Marketplace / platform plays.** Expansionist flagged as biggest blind spot by four of five peer reviews. Right thesis eventually; wrong as v1.0 scope. A marketplace with zero plugins is a ghost town that signals abandonment.

## Blind spots only the peer review caught

1. License + monetization decision before scope lock. Support obligations of "v1.0" label.
2. Anthropic shipping its own desktop client mid-roadmap (existential).
3. Distribution surface. Where Hebrew/Israeli + non-US power users actually discover this. GitHub stars aren't distribution.
4. The first 60 seconds. API key setup, first successful prompt — no advisor proposed it as a phase, it should be one.
5. Trust posture for a tool holding API keys. Senior devs will read the code-signing chain before pasting their key.
6. Public beta / dogfood loop at week 4–6, not Big Bang 1.0 at week 24.

## The chairman's recommendation (replaces Option A in this plan)

**Reject Option A. Reject Phase 1 = Diff Excellence. Adopt a reframed Option B-toward-the-moat — a ~12-week 1.0, not 24.**

| Week | Ships |
|---|---|
| **1–2** | **Trust + Survival floor.** Windows EV code-signing cert + signed auto-update + crash reporting with consent + error reporting + telemetry-with-consent. License to operate; everything else sits on this. |
| **3–4** | **Cost HUD + /resume reading Claude's native session files.** Highest-ROI features; one is on the existing memory list. Two weeks. |
| **5–8** | **Mission Control (lite).** Multi-session + multi-worktree + per-agent status in one pane. Read-only orchestration view. No routines, no agent-to-agent handoff yet. This is the wedge Cursor and JetBrains cannot say. |
| **9–10** | **Diffs at "good enough."** Split view, decorations, accept/reject. No word-level, no tree-sitter, no block-map. Ship the commodity at commodity quality. |
| **11–12** | **Onboarding + first-60-seconds + Hebrew/multi-account polish as the launch positioning.** Public 1.0. |

Public beta at week 6. Real 1.0 at week 12.

**Pick one persona explicitly: the non-US senior dev or small consultancy running Claude Code against multiple client accounts on Windows.** Other personas served as side effects.

**Cut from v1.0** (all explicit cuts per council): plugin marketplace, CI watcher, code intelligence (LSP), preview pane, bug-report bundler, routines gallery, viral session-share loops, paid tiers, agent-to-agent handoff. v1.x or v2 material.

## The one thing to do first

**Order the Windows EV code-signing certificate.** 1–2 week external CA dependency, the only item with a hard wall-clock blocker, and every "trust" feature downstream depends on it. Starting Monday means it's done by the time you need it.

## TL;DR

Five advisors and five peer reviews converged: Phase 1 = Diff Excellence is the trap, 24 weeks is fiction (real budget ~12–14), and the defensible wedge is multi-session orchestration + Hebrew + Windows + multi-account — not diffs. Adopt a reframed Option B in ~12 weeks: trust/signing floor first, then Cost HUD + /resume, then Mission Control lite, then "good enough" diffs last — and pick one persona (non-US dev on Windows) instead of all four. Start Monday by ordering the Windows code-signing cert; everything else can wait a week, that cannot.

## Decision required from Yoav

The council is unanimous against the original Option A and against Diff-as-opener. Three paths from here:

1. **Accept the council's reframed Option B-toward-the-moat** as the v1.0 plan. Rewrite the body of this plan to match.
2. **Override the council** (precedent: Yoav has done this on solo + full-scope + public-OSS-from-day-one before). Per the memory file `feedback_collaboration_style.md`, overrides are valid — but rule 12 says I have to flag honestly that on *this* call, the override risk is asymmetric: if the council is right, "diff first" costs 4 weeks plus a reputation hit that's hard to recover from. If the council is wrong, you discover that in week 5 of B and re-route. The downside of overriding here is bigger than the downside of accepting.
3. **Hybrid**: accept the council's structural changes (12-week scope, one explicit persona, trust floor first, Cost HUD second) *and* keep some diff investment, but as a "good enough" component inside Mission Control rather than as the v1.0 headline.

My recommendation: **Hybrid (option 3).** It honors the council's load-bearing claims (timeline, persona, trust floor, wedge) while keeping Yoav's explicit "clear diffs" requirement at "good enough, shipped inside Mission Control" rather than dropping it entirely. The pure-council path drops diffs to week 9; the hybrid integrates them into the orchestration story at week 7–8 so they ship alongside Mission Control as a single "see what your agents are doing" surface.

