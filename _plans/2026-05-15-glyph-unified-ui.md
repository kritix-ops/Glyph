---
project: Glyph
date: 2026-05-15
status: approved, pre-implementation
authors: Yoav, Claude (Opus 4.7)
phase: 2.5 (re-scope)
supersedes: 2026-05-14-glyph-phase2-pty.md (the Raw-CLI-toggle direction)
---

# Glyph: Unified UI — claude as engine, Glyph as the wrapper

## What this plan corrects

The previous Phase 2 plan landed a Chat / Raw CLI view-toggle on every tab (`session.viewMode`). After living with it, Yoav surfaced the actual vision:

> "100% working with claude terminal in the background as the source and engine, and that glyph will inherit all abilities but customise the ui and add options, so that we don't have to develop all features on our own. Keep glyph design, but it will actually be claude code terminal in the background."

The view-toggle violated this. The Raw CLI tab was unmodified claude embedded inside Glyph — a second surface, not a customisation. Glyph became "two apps in one." This plan removes that split and commits to a single UI where every claude feature lives inside the chat surface, rendered in Glyph's design.

## Goal

**One UI. Claude in the background. Every meaningful slash command and feature exposed through Glyph's own components — without re-implementing claude's intelligence.**

## Non-goals

- We are NOT competing with Anthropic's official Claude Code. This is a personal customisation project that happens to be public OSS.
- We are NOT re-implementing claude's logic. Claude does the work; Glyph wraps the UI.
- We are NOT trying to surface 100% of the 86 official slash commands. ~25 of them configure the terminal itself (`/tui`, `/color`, `/scroll-speed`, `/keybindings`, `/statusline`, `/chrome`, `/desktop`, `/heapdump`, `/voice`, `/radio`, `/stickers`, etc.) and don't translate to a GUI by design.

## Architecture (4 backends, 3 UI patterns)

Every command in Glyph routes through one of four **backends** and renders via one of three **UI patterns**. Always one of each.

### Backends — where claude (or claude's state) lives

| Backend | What it does | When used |
|---|---|---|
| **Chat prompt** (`--print stream-json`) | Sends a prompt to claude; receives structured JSON back. Already running for every chat message. | Whenever the command is "claude does an intelligent thing" — `/init`, `/compact`, `/recap`, `/review`, `/security-review`, `/insights`, `/goal`, `/explain`, `/plan` |
| **Filesystem / state** | Reads or writes claude's own config files in `~/.claude/` or the workspace | `/agents` (read `~/.claude/agents/`), `/skills`, `/memory`, `/hooks`, `/plugins`, `/mcp`, `/resume`, `/branch`, `/config`, `/theme` |
| **System call** | Tauri command invokes a local OS tool | `/diff` (run `git diff`), `/export` (write file), `/copy` (clipboard), `/add-dir` |
| **Transient PTY** | Spawns claude in interactive REPL inside a brief modal, auto-closes when the command exits | `/login`, `/rewind` only — the two commands that have multi-turn state in claude itself that we can't reproduce |

Claude is the **engine** in two senses: it does the intelligence for chat-prompt commands, and it owns the state for filesystem-backed commands. Glyph reads / wraps / displays.

### UI patterns — what the user sees

| Pattern | Visual | When used |
|---|---|---|
| **A. Inline modal** | Centered overlay matching the AccountModal / QuickPicker style. Hebrew labels, white card, Glyph border. Closes on Esc / overlay click / explicit button. | Commands that need input from the user before claude acts (`/init`, `/config`, `/theme`, `/agents` editor, `/skills` picker, `/hooks` editor, `/branch` form) |
| **B. Result card** | A rich card rendered inline with chat bubbles. White background, Glyph border, structured content (diff viewer, token grid, list, timeline). User can scroll past it; it stays in the transcript. | Commands that produce displayable data (`/diff`, `/context`, `/usage`, `/recap`, `/insights`, `/agents` list, `/skills` list, `/mcp` list, `/plugin` list, `/rewind` timeline, `/resume` picker, `/release-notes`, `/team-onboarding`) |
| **C. Notice bubble** | The small grey ℹ pill already shipped. Centered, single line or multi-line. | Acknowledgments and errors (`/clear`, `/copy` confirmation, `/export` confirmation, `/branch` confirmation, `/rename` confirmation, any operation success/failure) |

### The transient PTY exception

For `/login` and `/rewind` only, a **modal opens with xterm inside**, runs claude for the command duration, and auto-closes when claude exits. The xterm/tauri-pty infrastructure shipped in Phase 2.2 is reused for this — the code isn't wasted.

The user **never sees a persistent terminal tab**. There is no view toggle. The modal is an implementation detail, transient, command-scoped.

## What gets removed

- `session.viewMode: 'chat' | 'raw'` field — gone.
- The Chat / Raw CLI toolbar toggle — gone.
- `<RawCliView>` as a session-level alternative to chat — gone.
- The `viewMode === 'raw'` conditional in the main render — gone.
- `handleViewChange` and `onViewChange` prop chain — gone.

## What gets added

- `<TransientPtyModal>` component — accepts `{ command, args, onClose }`, mounts xterm + tauri-pty just like the old RawCliView, but as a modal that closes when the child process exits.
- App-level `transientPty: { command, args } | null` state to drive it.
- A handful of new components (one per pattern):
  - `<InitModal>` — first inline-modal example
  - `<DiffCard>` — first result-card example
  - Future: per-command components that follow these two reference implementations

## What stays

- The existing chat view (Pattern A, `--print stream-json`) — unchanged. This is the primary surface.
- The slash palette (typing `/`) — unchanged.
- All 11 native handlers already shipped — unchanged.
- The Account modal, QuickPicker, FileViewerModal — these are the modal style template; new modals follow the same look.
- The `notice` role and `NoticeBubble` — Pattern C is already shipped, just gets more callers.
- xterm.js + tauri-pty deps and plugin registration — reused for the transient modal.

## Command inventory (target end-state)

| Command | Backend | Pattern | Status |
|---|---|---|---|
| `/clear`, `/new`, `/reset` | filesystem | C notice | ✓ shipped |
| `/usage`, `/cost`, `/stats` | filesystem | A modal (Account) | ✓ shipped |
| `/help` | static | C notice | ✓ shipped |
| `/exit`, `/quit` | filesystem | (closes tab) | ✓ shipped |
| `/copy` | system call | C notice | ✓ shipped |
| `/agents` (list) | filesystem | B card | ✓ shipped as notice; upgrade to card |
| `/agents` (set) | filesystem | A picker | ✓ shipped (palette pick) |
| `/skills` | filesystem | B card | ✓ shipped as notice; upgrade to card |
| `/memory` | filesystem | A editor | ✓ shipped (FileViewerModal) |
| `/model`, `/effort`, `/permissions` | filesystem | A picker | ✓ shipped (QuickPicker) |
| `/init` | chat prompt | A modal | ⏳ next |
| `/diff` | system call (git) | B card | ⏳ |
| `/context` | filesystem (result data) | B card | ⏳ |
| `/recap` | chat prompt | B card | ⏳ |
| `/insights` | chat prompt | B card | ⏳ |
| `/compact` | chat prompt | C notice + chat resume | ⏳ |
| `/review`, `/security-review` | chat prompt | B card | ⏳ |
| `/branch`, `/fork` | filesystem (new tab w/ resume) | C notice | ⏳ |
| `/resume` | filesystem | B card (picker) | ⏳ |
| `/export` | system call | C notice | ⏳ |
| `/rename` | filesystem | A inline | ⏳ |
| `/theme` | filesystem (Glyph settings) | A picker | ⏳ |
| `/config`, `/settings` | filesystem | A modal | ⏳ |
| `/hooks` | filesystem | A editor | ⏳ |
| `/plugin` | filesystem | B card | ⏳ |
| `/mcp` | filesystem | B card | ⏳ |
| `/add-dir` | filesystem | C notice | ⏳ |
| `/goal` | chat prompt + state | C notice + pill | ⏳ |
| `/login` | transient PTY | popup | ⏳ |
| `/rewind` | transient PTY | popup | ⏳ |
| Bundled skills (`/batch`, `/loop`, `/schedule`, `/simplify`, `/claude-api`, `/debug`, `/fewer-permission-prompts`) | chat prompt (CLI passes them) | (assistant response in chat) | ✓ already work |
| User skills (`/hebrew-content-writer`, `/llm-council`, `/vercel:*`, etc.) | chat prompt (CLI passes them) | (assistant response in chat) | ✓ already work |
| Out of scope — CLI internals | n/a | hidden from palette | `/tui`, `/color`, `/scroll-speed`, `/keybindings`, `/statusline`, `/chrome`, `/desktop`, `/heapdump`, `/voice`, `/radio`, `/stickers`, `/sandbox`, `/passes`, `/upgrade`, `/privacy-settings`, `/extra-usage`, `/fast`, `/focus`, `/mobile`, `/ios`, `/android`, `/install-github-app`, `/install-slack-app`, `/web-setup`, `/setup-bedrock`, `/setup-vertex`, `/remote-control`, `/remote-env` |
| Cloud APIs (future, separate work) | external API | varies | `/autofix-pr`, `/ultrareview`, `/ultraplan`, `/teleport`, `/pr-comments`, `/install-*` |

**Net**: ~30 commands land as native Glyph UI. ~14 already work as skills. ~2 use transient PTY. ~25 CLI-internals are hidden from the palette. ~7 are cloud-API future work.

## Delivery rhythm

- **No deadline.** This is craft. One command at a time, in the order Yoav actually wants to use them.
- **No "sprint."** Each command lands when it lands.
- **Each command is self-contained.** Reference implementation: `/init` (Pattern A) and `/diff` (Pattern B). All future commands inherit the same style.
- **Raw CLI refactor is the prerequisite.** ~1 hour: remove the toggle, convert `RawCliView` into `TransientPtyModal`, wire up the modal state. After that, new commands all land in the unified pattern.

## Security & safety (rule 13)

- **Chat-prompt commands** carry the same risk as any user prompt — the existing permission picker / Bypass mode safeguards apply.
- **Filesystem-backed commands** read/write under `~/.claude/` or the active workspace; standard path validation applies (no traversal).
- **System-call commands** wrap specific Tauri commands; each gets its own permission entry in `capabilities/default.json` (e.g. `git diff` runs via `Command::new("git")` — already covered).
- **Transient PTY** inherits the same posture as the prior Raw CLI implementation (kills the child on modal close, no orphaned processes).

## Lazy-user walkthrough (rule 10)

Concrete first-message flow under the new design:

1. User opens Glyph. Sees the chat view, exactly like today. Status bar, tabs, composer, Hebrew RTL.
2. User types `/`. Palette opens with all available commands + descriptions (already shipped).
3. User picks `/init` and hits Enter (current behavior: insert into draft). Then hits Enter again to send.
4. Glyph's dispatcher recognises `/init` → opens the InitModal (Pattern A) on top of the chat.
5. User fills the form. Clicks "Generate".
6. Modal closes. Glyph sends a structured prompt to claude in the background: "Generate a CLAUDE.md for this project: [user's inputs]. Reply with markdown only."
7. Claude responds. Glyph writes `CLAUDE.md` to the workspace.
8. A notice (Pattern C) appears in the chat: "✓ CLAUDE.md created at workspace/CLAUDE.md · [open]".
9. User clicks "open" → existing FileViewerModal shows the file in CodeMirror.

No mode switch. No terminal. One surface throughout.

## Decision log

1. **View-toggle abandoned.** Raw CLI view-as-mode introduced a second surface that violated the "claude in background, Glyph wraps" vision. Replaced with transient PTY modal for the two commands that genuinely require it.
2. **No TUI scraping.** The May 13 council's rejection of TUI-scraping as a primary engine stands. The unified UI achieves the same end (everything in Glyph's design) via claude's structured interfaces (chat-prompt, filesystem state, system calls) — not via parsing claude's terminal output.
3. **Personal craft, not product.** Acknowledged explicitly. No deadlines, no "ship v0.2 for users," no competition framing. The user is Yoav. Glyph improves Yoav's daily Claude Code experience.
4. **86-command parity not pursued.** ~25 commands genuinely don't translate to a GUI. We hide them from the palette rather than faking implementations.

## Open items

- The Glyph theme picker (Pattern A) implies Glyph's own settings file separate from claude's. Define schema during `/theme` build.
- `/login` integrated transient flow: tested via probe (May 14) — claude prints OAuth URL, expects code-paste back. Need to decide whether to use the device-code paste flow OR the localhost-callback flow (claude switches based on TTY detection — embedded xterm IS a TTY).
- `/rewind` requires either reading claude's checkpoint state from disk OR using the transient PTY. Filesystem path is preferable if claude's checkpoint files have a stable schema; otherwise transient PTY.
- "Glyph design system" — these inline modals / result cards should share visual language. Right now we have ad-hoc Tailwind. A small `<GlyphCard>` / `<GlyphModal>` pair would reduce duplication as more commands ship. Build the first instance for `/init`, factor on the second (`/diff`).

## Definition of done (per command)

A command is "done" when:
- It's invokable from the slash palette.
- The Pattern A / B / C surface renders correctly in Hebrew RTL and English LTR.
- Backend dispatch (chat prompt, filesystem, system call, or transient PTY) is wired.
- The command no longer appears in `DEFERRED_INTERACTIVE_COMMANDS` (or the "Raw CLI required" notice fires for it).
- Manual test in dev passes the golden path AND one edge case (empty input, error, cancel).
- **Diagnostic logs at every step (see Observability below)** — pasting the console output of a failed run unambiguously identifies which step broke.

## Observability (CLAUDE.md rule 14)

Every command shipped under this plan MUST emit `console.info` logs at each step of its flow, namespaced `[glyph <area>]`. Surfaced lessons from the `/theme` debugging session — without these, "X does nothing" is unactionable. Concrete checklist per command:

1. **Palette dispatch** — `[glyph palette] selectPaletteItem { value, kind, hasDispatcher }` and `[glyph palette] dispatch result { value, handled }` (already wired in `selectPaletteItem`).
2. **Handler entry** — first line of each switch case: `console.info('[glyph <cmd>] case <cmd> HIT', { ...args })`.
3. **Branch decisions** — every `if (...)` inside the handler that picks one path vs another: log which branch took and the gating values.
4. **Backend invoke entry/exit** — both sides of every `invoke(...)`:
   - Frontend: `console.info('[glyph backend] invoke <name>', args)` before and `console.info('[glyph backend] invoke <name> result', result)` after.
   - Rust: `log::info!("[glyph backend] <name>: entered with X")` and on success/error.
5. **State transition** — log the boolean value when toggling modal/picker state: `console.info('[glyph <cmd>] setOpen(true)')`.
6. **Render conditional** — at the JSX site of the modal/picker, log the gating state on every render: `console.info('[glyph <cmd>] render branch — <flag>=', flag)`.
7. **Settings persistence** — `[glyph settings] save patch=...` and `[glyph settings] load result=...`.

Logs stay in production builds unless they're on a hot path (per-frame, per-message). User-action logs are cheap and the diagnostic value outweighs the byte cost.

For Rust commands invoked via Tauri, ALSO mirror with `log::info!` so a stderr capture and a console capture tell the same story. The `tauri_plugin_log` plugin is already initialised in `src-tauri/src/lib.rs::run()`.
