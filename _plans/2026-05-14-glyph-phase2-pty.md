---
project: Glyph
date: 2026-05-14
status: approved, pre-implementation
authors: Yoav, Claude (Opus 4.7)
phase: 2
parent_plan: 2026-05-13-glyph.md
---

# Glyph Phase 2: Slash command palette + Raw CLI escape hatch (Pattern C+A)

## What this phase ships

Two halves, each delivered independently:

1. **Slash command palette + skill/agent/plugin picker** as a first-class Glyph-native UI. Parses the `slash_commands`, `agents`, `skills`, `plugins`, `mcp_servers`, and `tools` arrays already present in the `system init` message every session emits.
2. **Raw CLI escape hatch** as a per-session view toggle, exactly as the May 13 plan committed to. xterm.js + `tauri-pty` running `claude` in interactive mode, with `--resume <session_id>` for state continuity.

Built for Windows + macOS. Linux deferred to Phase 2D (Distribution).

## Why this shape (decision log)

The Phase 2 entry conversation went: PTY → Pattern A vs Pattern B → council pass → probe of `--print stream-json` premise → revised picture.

**Pattern B (TUI-scrape secondary engine) is rejected.** The LLM Council on 2026-05-14 unanimously flagged it as re-opening the May 13 decision on speculation. The probe confirmed the speculation was load-bearing on a wrong claim:

```json
{"type":"thinking","thinking":"","signature":"Eo4HClkIDRgC..."}
```

The `thinking` block IS emitted in `--print` mode, but the `thinking` field is empty — only the encrypted `signature` carries content. The First Principles advisor's "thinking text is already in the stream" claim was false. Pattern C as originally framed (eliminate PTY entirely) does NOT work for thinking visibility.

**However**, the same probe revealed the `system init` message exposes the complete slash command, skill, agent, plugin, and MCP server inventory as structured data. Pattern C still wins for *slash commands* — they decompose to first-class Glyph actions or filesystem operations, no TUI scraping required.

This gives us **Pattern C+A**: Pattern C for slash commands, Pattern A's escape hatch for thinking and interactive-only commands. Neither half scrapes TUI output. Neither half walks back the May 13 council decision.

## Goals

1. Make every slash command discoverable in the Hebrew chat without typing exactly the right token.
2. Surface skills, agents, plugins, and MCP servers as visible affordances, not hidden config.
3. Give power users a real `claude` TUI when they want it (thinking visibility, `/compact`, `/init`, anything interactive-only) without breaking the structured chat experience.
4. Add zero new TUI-parsing maintenance burden.

## Non-goals

1. Bringing extended-thinking text into the structured Hebrew chat. The stream doesn't expose it; we don't fake it.
2. Cost tracking in Raw CLI view. Status bar will show "Raw CLI · cost not live-tracked" when in that view.
3. Slash command argument forms (typed arg pickers per command). Phase 3.
4. Linux build. Phase 2D.

## Requirements

### Slash command palette

1. Typing `/` at the start of the prompt input triggers a typeahead dropdown.
2. Dropdown shows commands grouped by category: **Built-in**, **Skills**, **Agents**, **Plugins**, **MCP**, **Project commands**.
3. Each item shows: name, short description (when available from init metadata), category tag.
4. Filtered live by what the user types after `/`.
5. Arrow keys + Enter to pick; Escape closes; clicking picks.
6. RTL-aware layout: dropdown opens above the input if there is no room below; aligned to the right edge in Hebrew context.
7. On select, the command is dispatched to the right handler — see action map below.

### Native action map (Phase 2 initial set)

| Slash command  | Handler                                                                 |
|----------------|-------------------------------------------------------------------------|
| `/clear`       | Archive current session, open new session in same tab (preserves workspace + model + permission mode). |
| `/memory`      | Open `CLAUDE.md` for the current workspace in an editor side-panel (CodeMirror, reuse existing file viewer). Save persists. |
| `/context`     | Show context-window stats popover from latest `result` message (`input_tokens`, `cache_read_input_tokens`, model `contextWindow`). |
| `/usage`       | Show cost/token usage popover from accumulated result messages.         |
| `/skill <name>`| Inject "Use the {name} skill for this turn" as a system-prompt prefix via `--append-system-prompt`. |
| `/agent <name>`| Spawn next turn with `--agent <name>`. Surface as a per-tab "active agent" pill. |
| `/init`        | Mark as Raw-CLI-only. Selecting it switches the view to Raw CLI and pre-fills the slash command. |
| `/compact`     | Mark as Raw-CLI-only. Same handling as `/init`.                         |
| `/review`      | Mark as Raw-CLI-only.                                                    |
| MCP-prefixed   | Insert as plain text into the prompt (Anthropic handles via init).      |
| Plugin-prefixed| Same as MCP.                                                            |
| Project commands (from `.claude/`) | Same as MCP — pass through as text.                |

Commands not in this initial set: surface in the palette but greyed out with hover tooltip "Available in Raw CLI view". Click switches to Raw CLI and prefills.

### Raw CLI escape hatch

1. Each tab header gets a small toggle: **שיחה** (Chat) / **CLI גולמי** (Raw CLI). Default: Chat.
2. Chat view: existing structured stream-json experience, unchanged.
3. Raw CLI view: full-bleed xterm.js (`@xterm/xterm` v5 + `@xterm/addon-fit`) attached to a `claude` process spawned via `tauri-pty`.
   - Command: `claude --resume <session_id>` if the session has a `session_id` from a prior turn, otherwise plain `claude`.
   - Includes `--add-dir <attachments_dir>` per existing attachment plumbing.
   - Inherits the tab's permission mode via `--permission-mode <mode>`.
   - Inherits the tab's model via `--model <model>`.
   - Inherits the tab's effort via `--effort <level>`.
4. Toggling from Raw to Chat: send `Ctrl+C` then `\nexit\n` to PTY, wait up to 2s for clean exit, force-kill if needed. Save the last visible session_id for re-resume on the Chat side.
5. Toggling from Chat to Raw: stop any in-flight `--print` child, mark engine as paused, spawn PTY with `--resume`.
6. Status bar in Raw view: workspace, model, "Raw CLI · cost not live-tracked", connection state.
7. Hebrew lines render correctly per-line in xterm.js (xterm handles bidi at the line level natively).
8. Window resize → call `fitAddon.fit()` and `pty.resize(cols, rows)`.
9. Process exit → show "Process exited with code N" in the terminal and auto-flip back to Chat view after 3s.

### Persistence

1. Per-session `view_mode: "chat" | "raw"` in `state.json`. Default `"chat"`. Restored on app start.
2. PTY handles are NOT persisted — on app restart, Raw-view sessions reopen in Chat view (their session_id stays). User can re-toggle to Raw to spawn a fresh PTY with `--resume`.

## Architecture

The codebase is intentionally monolithic: the entire frontend lives in `src/App.tsx` (3684 lines as of v0.1.0) and the entire backend in `src-tauri/src/lib.rs` (942 lines). New surfaces below are named as logical components for clarity, but they slot **inline** into those two files matching the existing ordering convention (types → helpers → constants → smaller components → larger components → App). No new files unless something genuinely warrants its own module.

### Frontend additions (all in `src/App.tsx`)

- `PaletteItem` type, `buildPaletteItems(session)` helper, new fields on `Session` for skills/agents/plugins/mcpServers (init metadata).
- `SlashPalette` component (typeahead dropdown, RTL-aware, keyboard-nav).
- `dispatchSlashCommand` helper (command → native action map; falls back to text insertion or "Raw CLI only" marker).
- `RawCliView` component (xterm.js wrapper, attaches to PTY bridge).
- `ViewToggle` component (tab-header chat/raw switch).
- New session field: `viewMode: 'chat' | 'raw'`.

### Backend additions (all in `src-tauri/src/lib.rs`)

- PTY registry: `Mutex<HashMap<String, PtyHandle>>` keyed by `session_uid`, mirroring the existing child-process registry.
- Tauri commands: `spawn_raw_cli`, `write_raw_input`, `resize_raw_pty`, `kill_raw_pty`.
- Tauri event: `raw-pty-data-{uid}` carrying bytes from PTY → xterm.
- Init message: no Rust changes required for 2.1 — the existing `sdk:system` emit already forwards the entire raw JSON; the frontend just needs to read more fields out of it.

PTY registry: `Mutex<HashMap<SessionUid, PtyHandle>>` mirroring the existing child-process registry pattern. Tauri event `raw-pty-data-{uid}` carries bytes from PTY to xterm.

### New dependencies

- `tauri-pty` (npm) — Tauri 2 + ConPTY/Unix-PTY abstraction. Context7-verified.
- `@xterm/xterm` v5
- `@xterm/addon-fit`

No new Rust crates required; `tauri-pty` is npm-side with a Rust plugin already bundled.

## Phasing (sequencing within Phase 2)

| Sub-phase | Days | Ships                                                         |
|-----------|------|---------------------------------------------------------------|
| 2.1 | 3–5 | Slash command palette + skill/agent picker. Native action map for `/clear`, `/memory`, `/context`, `/usage`, `/skill`, `/agent`. Other commands surfaced as "Raw CLI only" stubs. |
| 2.2 | 5–8 | Raw CLI escape hatch on Windows. PTY plumbing, xterm.js wire-up, view toggle, `--resume` continuity, status bar update. |
| 2.3 | 3–5 | macOS port. tauri-pty on darwin, fitAddon font sizing, code-signed-by-self-cert macOS test build (no notarization yet). |
| 2.4 | 2 | QA pass: golden path, edge cases, error paths, regressions. Update README + screenshots. |

Total: ~2.5–3 weeks part-time.

**Off-ramp**: 2.1 ships independently. If 2.2/2.3 hit unexpected ConPTY or darwin issues, the palette is already live and useful. The escape hatch can slip to 2.5 without blocking value.

## Alternatives rejected

| Alternative | Why rejected |
|-------------|--------------|
| **Pattern A only** (no slash palette) | Misses the bigger win — the init message already exposes the full inventory. Building only the PTY tab leaves a major UX upgrade on the table. |
| **Pattern B (TUI-scrape secondary engine)** | LLM Council 2026-05-14 unanimous against; re-opens settled May 13 decision; probe confirmed the cheap premise (thinking text in stream) is false. |
| **Dual coexistence (Pattern 3)** | Same session driven by two engines simultaneously → double-bill risk + `--resume` semantic ambiguity. |
| **Wait for Anthropic to expose thinking text upstream** | Reasonable in parallel (file an issue) but blocking Phase 2 on it is unbounded waiting. |

## Security and safety (rule 13)

- **Raw CLI permission posture**: PTY-spawned `claude` inherits permission mode via `--permission-mode <mode>` at spawn. Bypass mode requires the same typed-confirmation gate that exists today before the toggle even appears.
- **Slash command filesystem access**: `/memory` opens `CLAUDE.md` only within the workspace root. Path validation: resolve against workspace cwd, reject any traversal outside.
- **`/skill` / `/agent` injection**: injected via `--append-system-prompt` — same trust boundary as user-typed prompts. No new escalation path.
- **PTY input handling**: clipboard paste into xterm is the same risk surface as chat-view paste (already mitigated by Glyph's image-paste workspace-scoping). PTY plain-text input has no privileged path.
- **Credential surface**: unchanged. `claude login` state on disk; Glyph reads via spawn, never persists or logs credentials.
- **Audit log**: bypass-mode tool calls in Raw CLI view still need to land in the audit log. Since the structured stream isn't parsed in Raw view, the audit log will show "Raw CLI session — see `claude` history for tool calls" rather than per-call entries. Document this as a known limitation; revisit in Phase 3.

## Lazy-user walkthrough (rule 10)

1. User opens Glyph: chat view, same as today. Zero new visible surface until they type `/`.
2. User types `/`: typeahead dropdown appears with categorized commands. Searchable. Arrow keys + Enter or click.
3. User picks `/memory`: a CodeMirror panel slides in showing `CLAUDE.md`. Edit + save. Closes back to chat. No mental model required beyond "this is my project's memory file."
4. User picks `/skill hebrew-content-writer`: chat shows "Skill ready: hebrew-content-writer" pill. Next turn uses it. User does not need to know what `--append-system-prompt` is.
5. User picks `/compact`: tooltip says "Available in Raw CLI view." Single click switches the view AND pre-fills `/compact`. User hits Enter, sees the TUI run compact, can toggle back when done.
6. User clicks "CLI גולמי" toggle: xterm fills the message area. Hebrew renders correctly per line. The status bar updates. Toggle back at any time.
7. User closes the app mid-Raw-view: app restart restores them in chat view with the same session_id; re-toggling spawns a fresh PTY with `--resume`. No lost transcript.
8. PTY exits unexpectedly: xterm shows the exit code, auto-flips back to chat after 3s. User loses nothing.

## Costs (rule 8)

No new third-party paid services this phase. Apple notarization ($99/yr) and Windows OV cert ($200–500/yr) are explicitly Phase 2D (Distribution) territory, not 2.1–2.4.

Per-turn API cost is unchanged for chat view. Raw CLI view uses the user's own `claude login`; same per-token economics. **One verified gotcha**: setting `--max-budget-usd 0.10` does NOT prevent a single turn from spending $0.26 if cache-creation costs land first. Surface this in the Raw CLI status bar tooltip so power users understand the limit is post-hoc.

## Open items

1. Verify `--agent <name>` spawn behavior (is the agent permission scope passed correctly? Probe needed before 2.1).
2. Verify `--append-system-prompt` is the right vector for `/skill <name>` injection vs. inline prompt prefix.
3. Confirm `tauri-pty` works against the Tauri 2 version Glyph currently pins (`tauri = "2"` per `Cargo.toml`; verify ConPTY path).
4. Decide xterm.js theme — match the existing dark Glyph palette or its own contrast-optimised theme.
5. Anthropic upstream issue: file one asking whether thinking text could be exposed in `--print stream-json` (would obsolete the Raw CLI thinking-visibility justification in a future phase).

## Definition of done

- `/` opens the palette in chat view. Every category present in the init message renders. Filtering works.
- All native-action commands in the initial map dispatch correctly to their handlers.
- "Raw CLI only" commands switch the view and prefill.
- Raw CLI view spawns `claude` with `--resume` on Windows and macOS, attaches xterm correctly, handles resize, handles Ctrl+C, handles process exit.
- View toggle persists across app restart (chat view always restored; raw view re-derives).
- Hebrew renders correctly in both views.
- README updated with screenshots.
- v0.2.0 git tag, but **no GitHub release yet** (distribution gating waits for Phase 2D).
