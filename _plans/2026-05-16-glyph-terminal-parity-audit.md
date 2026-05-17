---
project: Glyph
date: 2026-05-16
status: audit + roadmap, decisions in progress
authors: Yoav, Claude (Opus 4.7)
phase: 2.6 (parity expansion)
related: 2026-05-15-glyph-unified-ui.md (Phase 2.5 architecture — chat-prompt / filesystem / system-call / transient-PTY backends + Pattern A/B/C UI)
---

# Glyph terminal parity audit + roadmap

## Context

Yoav asked: "make sure these Claude Code terminal features are implemented and possible in Glyph. Then deeply investigate Warp, Ghostty, Alacritty, and read [yaw.sh + growyouragency articles], and find more awesome features online. I want us to be the best of the best without paying any extras."

This document captures (a) what was found, (b) what's already in Glyph, (c) what's worth shipping next, and (d) what was actively in flight as of the session that produced it.

## 1. Audit: Claude Code terminal features vs. Glyph today

The Anthropic screenshot lists nine "Key Terminal Commands & Features" and "Advanced Native Capabilities." Their status in Glyph at the start of 2026-05-16:

| Screenshot feature | Glyph status | What's missing |
|---|---|---|
| Direct Shell Execution (`!cmd`) | **Shipped this session** | Added 2026-05-16: backend `glyph_run_shell`, frontend `ShellBubble` (Pattern B), `ShellQueueChip`, auto-prepend queue, opt-out checkbox. See § 6. |
| File Mentions (`@`) | **Implemented (good)** | Drag-drop, double-click from sidebar, `@path` token insertion all work. No `@` typeahead from keyboard yet; discovery is sidebar-driven. |
| Backgrounding (`Ctrl+B` / `/bg`) | **Stub only** | `/bg` is in palette as text. No way to background a streaming session. |
| Time-Travel (`/rewind`) | **Stub only** | In palette as text; `--print` mode can't actually run `/rewind`. Needs transient-PTY modal (Phase 2.5 designated `/rewind` as one of two transient-PTY exceptions) or a native checkpoint UI. |
| Custom Statusline (`/statusline`) | **Glyph has its own** | StatusBar with workspace/model/tokens/cost. Not user-customizable today. |
| `/compact` & `/clear` | **Partial** | `/clear` is wired as a native action (archive transcript + reset session). `/compact` is a chat-prompt-backed native action per Phase 2.5. |
| Agent Management (`claude agents`) | **Partial** | `SessionSwitcherModal` exists. Tabs are flat (no pin/reorder beyond drag-reorder). No "remote control" of background sessions. |
| Multi-Directory (`/add-dir`) | **Shipped** | `addedDirs` per session, `--add-dir` flag passed to claude. UI: native action via slash palette. |
| Skill Creation (`/skills`) | **Stub only** | Palette lists skills from init. No native action handler to inject `--append-system-prompt`. Planned for Phase 2.5 (`/skill <name>`). |

**Bottom line:** Glyph is excellent at the **structured chat** half (Hebrew RTL, tabs, attachments, file tree, status, permission picker, voice, drag-to-tear-off tabs, branch picker, transient-PTY modal, session archive). The **agentic/terminal** half — direct shell execution, checkpoints, backgrounding, multi-session orchestration — was mostly stubs at audit start. `!cmd` shipped this session closes the largest gap.

## 2. Calibration finding: codebase moved far beyond memory

Memory said Glyph was at v0.1 + Phase 2 pre-implementation. Actual state at audit:

- `App.tsx`: **3,684 → ~12,000 lines** (+8,985 insertions). `lib.rs` +1,111 lines.
- A newer plan **supersedes** Phase 2 PTY: `_plans/2026-05-15-glyph-unified-ui.md` (Phase 2.5). The Raw CLI view-toggle was scrapped. New architecture: claude in the background as engine; every command rendered in Glyph's own UI through one of three patterns (A inline modal / B result card / C notice bubble) routed to one of four backends (chat-prompt / filesystem / system-call / transient-PTY).
- Shipped beyond memory's record: per-session color, `SessionSwitcherModal`, `/add-dir`, `/diff` (Pattern B reference impl), `/goal` (prepended to every prompt), `/init`, `/recap`, `/insights`, `/review`, `/security-review`, `/compact` native chat-prompt commands, window pre-warming, tab tear-off into new window, sidebar slide-out animation, tray icon, archived sessions, branch picker + checkout, per-session mute, unread dot, desktop notifications, composer draft autosave, audio chime, glyph_oneshot_prompt backend.

Memory was updated at audit close to reflect this.

## 3. Competitive picture (researched 2026-05-16)

### Warp 2026 (cross-platform, GA, partial open source)
- **Blocks**: every command + output is a selectable / shareable / link-able unit with exit code, duration, timestamp.
- **Agent Mode**: three layers — Active AI (always-on hints), Agent Mode (interactive multi-step), Cloud Agents on Oz (autonomous).
- **MCP**: first-class. Claude Code's MCP servers reusable inside Warp.
- **Workflows / Notebooks / Drive**: parameterized saved commands, shared team library.
- **Command palette**: Cmd+P universal search across settings/actions/commands.
- **`@` mentions, voice input, slash commands** in the rich input editor.
- **Account-gated**; some features require login.

### Ghostty 1.3 (2026, macOS + Linux)
- **GPU-accelerated**, custom-shader rendering pipeline.
- **Hundreds of built-in themes**, separate light/dark themes.
- **Zero-config**.
- **Scrollback search** (Cmd+F / Ctrl+Shift+F), all matches highlighted.
- **Excellent font rendering + Unicode** (matters for Hebrew).

### Alacritty / Kitty / WezTerm
- All GPU-accelerated.
- **Kitty**: graphics protocol (inline images), Python extension API (kittens), tiling built-in.
- **WezTerm**: WebGPU front end, built-in multiplexer (no tmux needed), Lua config, supports all 3 image protocols (Kitty + Sixel + iTerm2).
- **Alacritty**: minimal, fastest raw rendering, no ligatures by design, no image protocol — pairs with tmux.

### Yaw (AI-coding-first terminal)
- **Auto-detects** Claude Code / Codex / Gemini CLI / Vibe launches → auto-splits a companion pane.
- **Integrated AI chat panel** across 9 providers.
- **Right-click "Explain / Fix This"** on output.
- **Broadcast mode**, paste history, snap grid layout, session restore.

### Claude Code itself
- **Worktrees**: `claude --worktree` (or `--worktree <name>`) for isolated parallel sessions.
- **Voice mode**: ~3× faster than typing, used heavily by Anthropic team.
- **Hooks** with `terminalSequence` field (added 2026): emit desktop notifications, window titles, bells.
- **Plugins**: `source: 'settings'` marketplace; pinned plugins auto-update to highest satisfying git tag.
- **/rewind** with code-only / conversation-only / both modes.
- **Statusline** with `rate_limits` field (5h + 7d windows).

## 4. Features worth importing, ranked

### Tier 1 — high value, low effort (~days each)
1. **`!` shell execution** — *shipped 2026-05-16*. See § 6.
2. **`@` keyboard typeahead** — fuzzy path picker on `@` keypress in composer.
3. **Per-session color** — *already shipped* (`session.color`, right-click → color).
4. **Scrollback regex search (Ctrl+F)** — all rivals have it; Glyph chat doesn't.
5. **Worktrees** — checkbox on "new session" → `claude --worktree <name>`. Native CLI feature, near-free.
6. **History recall (Up/Down) + line-editing shortcuts + Ctrl+R reverse search** — *in flight this session* (see § 6).

### Tier 2 — high value, medium effort (1–2 weeks each)
7. **Backgrounding (`Ctrl+B` / `/bg`)** — mark a streaming session as background; tab badge; notify on completion. Pairs naturally with existing `hasUnread` + desktop notification infra.
8. **`/rewind` native checkpoint UI** — track per-turn file edits via `PostToolUse` hook payload; "rewind to here" affordance on bubbles.
9. **Hooks editor UI** — settings panel writing `.claude/settings.json` with templates ("notify on completion", "play sound on error"). Hebrew labels, OS-native toasts via Tauri.
10. **Block model on chat bubbles** — Warp-style hover toolbar per bubble: copy, share-as-permalink, rerun, "ask Claude about this block."
11. **Multi-session orchestrator** — full-window summary view (`Ctrl+Shift+A`) with cost, status, model, recap; pin/reorder; click to focus. Partial today via `SessionSwitcherModal`.

### Tier 3 — medium value
12. **Split panes per tab** — Yaw's pitch. Layout engine needed.
13. **Voice mode polish** — `/voice` exists in baseline; Glyph has Web Speech wiring. Promote the button, add global hotkey, verify Hebrew `he-IL` quality on WebView2.
14. **Workflows / saved prompts** — `.glyph/workflows/*.md` with `{{var}}` placeholders.
15. **Custom themes** — Ghostty has hundreds; Glyph is hard-coded. Light/dark/custom-accent picker.

### Not for Glyph (table stakes for terminal emulators, not for an AI companion)
- GPU rendering, ligatures, shaders, image protocols, broadcast mode, SSH, Lua/Python scripting. Inherit whatever the host terminal does for our transient-PTY modal; don't compete.

## 5. Three roadmap options (with recommendation)

### Option A — Stick to Phase 2.5 as written, defer the rest
Slash palette dispatch + transient-PTY for `/login` + `/rewind`. Ship v0.2. Measure usage before expanding.
**Trade-off:** Glyph stays a chat wrapper with narrow transient-PTY fallback. AI-native terminal identity stays implicit. Competitors widen the lead on power-user features.

### Option B — Phase 2.5 + Tier 1 cluster (RECOMMENDED)
Phase 2.5 as-is, **plus** `!` shell, `@` keyboard typeahead, scrollback regex search, worktree opt-in, history + line-editing + Ctrl+R. ~4–5 weeks total.
**Why this wins:**
1. Glyph's competitive vulnerability is on the *power-user* axis, not thinking-visibility.
2. Five additions are individually decoupled — each shippable alone.
3. None add new attack surface beyond v0.1 + Phase 2.5.
4. Zero new third-party paid services (rule 8 clean).
5. Council pass per rule 11 was offered to pressure-test the expansion before committing.

### Option C — Phase 2.5 lite + Phase 3 power-user batch
Phase 2.5 ships palette + native actions only (no transient-PTY). Phase 3 bundles transient-PTY + worktrees + `!` + backgrounding + orchestrator + hooks UI + block model.
**Trade-off:** v0.2 ships without `/compact` or `/login` reachability. Communicable but a regression of the original Phase 2.5 promise.

## 6. What's already in flight from this session

Yoav approved Tier 1 features as a chain of small ships.

### Shipped (clean tsc + cargo check)
- **`!` shell execution** ([src-tauri/src/lib.rs](src-tauri/src/lib.rs): `glyph_run_shell` + `clip_tail_utf8`; [src/App.tsx](src/App.tsx): `'shell'` role, `ChatMessage.shell` field, `ShellBubble` Pattern B card, `executeShellCommand`, `ShellQueueChip`, fireSend auto-prepend with consumption marking, BiDi-locked numeric labels).
  - Per-output 4 KiB tail-cap when prepending; 8-entry / 32 KiB soft total cap.
  - "שלח לקלוד" checkbox per bubble (default on; becomes "✓ נשלח לקלוד" once consumed).
  - "ניקוי הכול" clear-all on the queue chip.
  - 30s shell timeout in backend; 256 KiB per-stream tail-cap.
  - Routes correctly while streaming (shell runs alongside in-flight claude turn; does not cancel).
  - Persisted with the rest of `messages` via existing toPersistable.

### In progress
- **History recall + line-editing shortcuts + Ctrl+R reverse search** ("Option C" from the shortcuts mini-roadmap). Decisions taken:
  - **History scope:** single shared timeline of all submissions (`!cmd`, prompts, slash commands stored as raw text).
  - **Storage:** per-workspace, capped 1000 entries each, dedupe consecutive duplicates.
  - **Persistence:** `app_local_data_dir/history.json` keyed by absolute workspace path; atomic temp+rename.
  - **Up/Down:** intercept only when cursor is on first/last line of the textarea content (matches bash behavior on multi-line input). Save in-progress draft on first Up; restore on Down past most recent.
  - **Line-editing shortcuts:** Ctrl+U (delete to start of line), Ctrl+K (delete to end of line), Ctrl+W (delete word backward), Ctrl+L (clear chat → maps to existing `/clear` native action).
  - **NOT overriding:** Ctrl+C, Ctrl+A, Ctrl+V — OS copy / select-all / paste stay intact.
  - **Ctrl+R modal:** substring filter, RTL-aware input, Up/Down to navigate matches, Enter to insert into composer, Esc to cancel. Most-recent-first ordering (matches bash semantics).

  Implementation status mid-session:
  - ✓ Backend `load_history` / `save_history` commands + invoke_handler registration.
  - ✓ `HistoryEntry` type added at module top-level.
  - ✓ `historyByWorkspace`, `historyLoadedRef`, `historySearchOpen` state declared in `App()`.
  - ◻ Load effect on mount (invoke `load_history`, hydrate map, flip ref).
  - ◻ Debounced save effect on `historyByWorkspace` change.
  - ◻ `handleHistoryAdd(text)` callback (dedupe + cap + setSessions).
  - ◻ Plumb `history` prop + `onHistoryAdd` + `onClearChat` + `onOpenHistorySearch` into `Composer`.
  - ◻ Composer onKeyDown branches for Up/Down/Ctrl+U/K/W/L/R.
  - ◻ `HistorySearchModal` component.
  - ◻ Append call in Composer's `submit` and `submitInterrupt`.

  Resume point: after writing this plan, continue from the "Load effect on mount" item above.

## 7. Open items / next steps

1. **Council pass (rule 11)** on Option B before formally adopting it as the Phase 2.6 plan. Specifically stress-test: scope-creep risk, sub-phase ordering, whether worktrees deserve their own sub-phase, whether `!` shell needs an allowlist for the "user pastes a curl into chat" case.
2. **`@` keyboard typeahead** — design pass needed (workspace file fuzzy match vs. last-typed paths vs. recently-opened).
3. **Scrollback search** — Ctrl+F on chat history with match highlighting. Should also search inside ShellBubble output.
4. **Worktree opt-in** — checkbox on "new session" → `claude --worktree <name>` + handle the workspace-trust dialog gracefully.
5. **Memory file update** — completed in-session: `project_glyph.md` now reflects post-v0.1 reality and Phase 2.5 supersession.
6. **Persistence smoke-test** — close + reopen Glyph with shell entries in queue, verify they restore with `includeInPrompt` and `consumedAt` intact.

## 8. Sources consulted

- [Best Terminal for Claude Code — yaw.sh](https://yaw.sh/blog/best-terminal-for-claude-code/)
- [Top 10 Terminal Apps for Claude Code 2026](https://growyouragency.group/top-10-terminal-apps-for-claude-code-2026/)
- [Warp All Features](https://www.warp.dev/all-features)
- [Warp Claude Code integration](https://www.warp.dev/agents/claude-code)
- [Warp 2026 changelog](https://docs.warp.dev/changelog/2026/)
- [Ghostty features](https://ghostty.org/docs/features)
- [Alacritty / Kitty / WezTerm 2026 comparison](https://dasroot.net/posts/2026/03/linux-terminal-emulators-alacritty-kitty-wezterm/)
- [Claude Code Worktrees](https://code.claude.com/docs/en/worktrees)
- [Claude Code Commands docs](https://code.claude.com/docs/en/commands)
- [Claude Code power user tips (Anthropic)](https://support.claude.com/en/articles/14554000-claude-code-power-user-tips)

## 9. Decisions ledger (this session)

| Decision | Picked | Why |
|---|---|---|
| Shell output routing to Claude | Queue + auto-prepend (Option 1) | Matches Claude Code TUI + Warp Agent Mode semantics; zero extra API turns; visible queue chip + per-bubble opt-out preserves user control. |
| `!cmd` safety gate | No confirmation, with byte caps + timeout + per-bubble opt-out | User typed `!` themselves — same trust boundary as opening PowerShell. Safety lives in caps / timeout / opt-out, not in confirmation prompts. |
| History scope | Per-workspace | Matches bash semantics where `cd ~/project && bash` has its own history. Tied to the user's mental model of project working sets. |
| History timeline | Single shared (shell + prompts together) | Bash/zsh have one history per shell. Filtering belongs to Ctrl+R, not to Up/Down. |
| Shortcuts scope | Option C (history + line-editing + Ctrl+R) | Chosen explicitly by Yoav over A or B. Closest to full terminal feel. |
| Override Ctrl+C / Ctrl+A / Ctrl+V | No | OS copy / select-all / paste are sacrosanct; gaining bash-equivalents not worth breaking universal muscle memory. |
