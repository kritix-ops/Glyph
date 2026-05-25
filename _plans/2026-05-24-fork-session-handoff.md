# Fork & Branch Session Handoff — Plan

**Date:** 2026-05-24
**Owner:** Yoav + Claude (Glyph project)
**Status:** Approved (revised 2026-05-24 to include native `--fork-session`).

## What this is

Two new actions on every row of `ResumePickerModal`:

- **Fork (briefing)** — opens a **new** Claude session pre-seeded with
  an AI-written summary of the source session. Fresh context, no
  history baggage.
- **Branch (full context)** — uses claude's native `--resume <id>
  --fork-session` to create a new session ID that inherits the FULL
  history of the source. Old session is left untouched; the branch is
  a live divergence point.

Three actions in total per row, including the existing **Resume**:

| Action | What claude command runs | Context inherited | Tokens per turn | Use case |
|---|---|---|---|---|
| Resume | `--resume <id>` | Full | Full | "Pick up the same session" |
| Branch | `--resume <id> --fork-session` (first turn only) | Full | Full | "Try a different direction without losing my place" |
| Fork | new session, briefing as first user message | Briefing only (~400 words) | Tiny | "Old context got poisoned, start clean with a briefing" |

Verified 2026-05-24 against `claude --help`: `--fork-session` exists
natively and is documented as "use with --resume or --continue."

## Why this is worth building

Users hit two failure modes regularly:

1. **Context exhaustion / drift** — the old session got long, made dead-
   end attempts, hit the auto-compact ceiling, or accumulated noise.
   Continuing it makes Claude slower and dumber per token. Resetting
   manually means rewriting the entire "where we are, what we tried,
   what's next" briefing by hand.
2. **Cold restart after a break** — user steps away for hours/days,
   comes back, doesn't want to scroll through 200 messages to remember
   where they were.

Both are solved by handing the new session a focused 5-section briefing
that Claude itself wrote while it still had perfect recall.

## Goals

- One click from the existing `/resume` picker → new tab with
  pre-injected handoff briefing.
- Briefing is structured (goal / decisions / files / state / next step),
  not a transcript dump.
- Review-before-send modal so the user can scrub secrets or edit
  emphasis (rule 13, rule 10).
- Same account + cwd as the source session by default. No model lock-in
  — fork respects the new tab's selected model.
- Zero new third-party costs. Reuses the user's existing Claude Code
  subscription via the same `glyph_claude_command_for` helper that all
  other spawns go through.

## Non-goals (v1)

- Background pre-summarization of every session (Option C from the
  proposal — rejected as wasteful).
- Fork from claude-native sessions (Option A picker section) — those
  don't have Glyph-side message history, so the source for the summary
  prompt is just `--resume <id>`'s server-side state. **Includable in
  v1 if it works; defer to v1.1 if the `--print --resume` path is
  flaky.**
- Cross-account fork. v1 forks to the source's account; switching
  accounts on the new tab is a separate user action.
- Multi-source fork (merge two sessions' contexts). YAGNI.
- Custom summary prompt template per session. The global setting is
  enough for v1.

## Chosen approach

### Fork: headless summary via `claude --print --resume <sourceId>`

Glyph spawns a one-shot:

```
claude --print --resume <sourceClaudeSessionId> --model <fast-summary-model>
  (prompt written to stdin)
```

`--resume` makes Claude load the full source-session context server-
side; the prompt is written to the child's stdin (matching the
existing Glyph spawn pattern at `lib.rs:529-533` — avoids "Input must
be provided" errors and Windows backslash issues); `--print` returns
the text and exits. No streaming UI needed — this is a single non-
interactive call wrapped in a spinner.

**Note on flag syntax** (corrected 2026-05-24): `-p` IS `--print` (a
boolean flag, no argument). The prompt is passed via stdin or as a
positional arg — not as the value of `-p`. The v1 backend uses stdin
to match the existing pattern.

### Branch: native `--fork-session` on the next turn

When the user clicks Branch, Glyph creates a new tab with
`claudeSessionId = <sourceId>` AND a one-shot flag
`forkOnNextTurn: true` on the Session. The next `start_session` call
appends `--fork-session` to the claude spawn. Claude responds with a
new session ID in its `system/init` event; Glyph's existing init-event
handler captures it and updates the tab's `claudeSessionId`, then
clears `forkOnNextTurn`. Subsequent turns are normal `--resume <newId>`
calls.

Net effect: zero new round-trips, zero new backend commands. Just one
new optional `fork_session: bool` param threaded into `start_session`
and one new transient field on `Session`.

**Why this over the alternatives:**

| Option | Why rejected |
|---|---|
| Read JSONL transcript, summarize in new session | Transcript can be huge; first user-turn becomes slow and expensive; we'd be reimplementing context loading badly |
| Pre-generate at session close (background) | Burns tokens on sessions the user never forks; cache-invalidation footgun if the source session is then resumed and extended |
| LLM Council call for the summary | Overkill; one model can produce a competent briefing in 5-15s |

### Briefing prompt (v1, tunable in settings)

```
You are summarizing this conversation so a new Claude session can pick
up where this one left off. Write a focused handoff briefing in
exactly this structure, in the same language as the conversation:

## Goal
One sentence: what we were trying to accomplish.

## Decisions
Bulleted list of decisions made and the reason for each. Skip dead
ends unless the dead end teaches the next session something
important.

## Files & areas touched
Bulleted list of file paths or modules with one-line "why this
matters." Skip files that were only read and not relevant.

## Current state
What is working, what is half-done, what is broken. Be concrete.

## Next step
The single, specific next action a fresh session should take. Not
"continue the work" — name the file, the function, or the question.

Keep the whole briefing under 400 words. Plain text, no
preamble, no closing remarks. If something is unknown to you, say
so explicitly — do not invent.
```

### Where the briefing goes in the new session

As the **first user message** of the new tab, prefixed with a fixed
sentinel so the new Claude treats it as context not as a task:

```
[Handoff from previous session — read for context, then await
my next instruction.]

<briefing text>
```

The new session's actual prompt happens on the user's *second*
message. This avoids the failure mode where Claude reads the briefing
and starts executing the "Next step" before the user has had a chance
to review or redirect.

### Review-before-send modal

After summary generation, surface the briefing in an editable
`<textarea>` inside a small modal:

- Primary button: **"Send to new session"** (creates the tab, injects
  the briefing as the first user message)
- Secondary: **"Copy & cancel"** (puts the text on the clipboard so
  the user can paste it elsewhere)
- Tertiary: **"Regenerate"** (re-runs the summary call)
- Default focus on the textarea, Esc cancels, Ctrl/Cmd+Enter sends.

This addresses rule 13 (secrets scrubbing) and rule 10 (lazy user can
just hit Send; careful user can edit).

## Architecture

### Backend (Rust)

**Modified command:** `start_session` (lib.rs:236-272)
- Accept a new optional `fork_session: Option<bool>` param.
- When `Some(true)` AND `resume_id` is set, append `--fork-session`
  after the existing `--resume <sid>` block (lib.rs:525-527).
- Log line: `log::info!("[stream spawn] --fork-session=true source={}", sid)`

**New command:** `glyph_fork_session_summary`

```rust
#[tauri::command]
async fn glyph_fork_session_summary(
    app: AppHandle,
    source_claude_session_id: String,
    source_account_id: Option<String>,
    prompt_template: String, // resolved from settings, frontend passes
    model_override: Option<String>, // resolved from settings
) -> Result<ForkSummaryResult, String>
```

Returns:
```rust
struct ForkSummaryResult {
    briefing: String,
    duration_ms: u64,
    model_used: String,
}
```

Implementation:
- Reuse `glyph_claude_command(_for)` so account isolation is
  preserved.
- Spawn `claude --print --resume <id> -p <prompt>` with the resolved
  account's `CLAUDE_CONFIG_DIR`.
- Apply `--model` only if user has explicitly overridden in settings.
- Hard timeout (default 60s, configurable in settings) so a hung
  spawn doesn't pin the picker.
- Stderr captured for the error path; surfaced verbatim to the
  frontend when the spawn exits non-zero.

**Location:** alongside `glyph_list_claude_sessions` in `lib.rs`
(line ~2965 area), so all the resume-adjacent backend lives together.

### Frontend (TypeScript)

**New modal:** `ForkReviewModal` in `App.tsx`, placed next to
`ResumePickerModal`.

**Extended row UI** in `ResumePickerModal`:
- Primary button stays "Resume" (current behavior).
- Add TWO small secondary buttons per row:
  - **Branch** (↪ glyph) — runs `--fork-session` on next turn.
  - **Fork** (✦ glyph) — generates briefing, opens review modal.
- Fork button shows a spinner + "Generating briefing…" while the
  backend call is in flight.
- Branch is instant — no spinner needed; tab opens immediately.
- On Fork error: inline red text under the row with the stderr
  message and a Retry link.
- Branch is disabled (with tooltip) when `claudeSessionId` is null.

**New Session field** (App.tsx, `Session` interface ~line 342):
```ts
// When set, the next start_session call appends --fork-session
// to the spawn so claude writes a new session ID instead of
// continuing the source one. Cleared after dispatch.
forkOnNextTurn?: boolean
```

**New handlers** alongside `onResume` / `onResumeClaude`:
- `onFork(entry: Session): Promise<void>` for Glyph-archive rows.
- `onForkClaude(entry: ClaudeSessionMeta): Promise<void>` for
  claude-native rows (only enabled if the entry has a `sessionId`).
- `onBranch(entry: Session): void` for Glyph-archive rows — synchronous,
  no backend call.
- `onBranchClaude(entry: ClaudeSessionMeta): void` for claude-native
  rows.

**Fork** → on Send, create a fresh tab exactly like the existing
`onResume` path EXCEPT:
- `claudeSessionId: null` (it's a brand-new session, not a resume)
- `messages: [{ role: 'user', text: <prefix + briefing>, … }]`
- Same `accountId`, `workspaceCwd`, `model`, `permissionMode`,
  `effort`, `goal`, `addedDirs` as the source (where present).
- New `uid`, new tab in the strip, active.
- Notice: "✓ Forked from <shortId>. Briefing sent as first message;
  send your next message to continue."

**Branch** → create a fresh tab like Resume's path, but ALSO:
- Set `forkOnNextTurn: true` on the new Session.
- DO NOT remove the source entry from the archive (Branch implies
  the user wants the source preserved as a diverge point).
- Notice: "↪ Branched from <shortId>. Next message creates a new
  session ID; the source stays intact."
- The send pipeline (where `start_session` is invoked) reads
  `forkOnNextTurn`, passes it to backend, and clears it on the
  session after dispatch.

### i18n keys (en + he)

Add under `modals.resume.*`:
- `forkButton` — "Fork (briefing)" / "פתח עם סיכום"
- `forkButtonTitle` — tooltip: "Generate a briefing of this session and start a fresh one"
- `forkBusy` — "Generating briefing…" / "מכין סיכום…"
- `forkError` — "Couldn't generate briefing: {{error}}"
- `branchButton` — "Branch (keep context)" / "ענף חדש"
- `branchButtonTitle` — tooltip: "Start a new session ID that inherits the full context of this one"
- `branchDisabledTitle` — tooltip when disabled: "No claude session ID — can't branch"

New section `modals.fork.*`:
- `title`, `intro`, `briefingLabel`, `sendButton`, `copyButton`,
  `regenerateButton`, `cancelButton`, `closeAria`

New notices under `chrome.notices2.*`:
- `forkReplayed` — "✦ Forked from {{shortId}}. Briefing sent as first message; send your next message to continue."
- `branchReplayed` — "↪ Branched from {{shortId}}. The next message creates a new session ID; the source stays intact."

### Settings (rule 15)

New group in `SettingsView.tsx` → Claude Coverage section (where
the harness toggles already live):

**Fork (handoff to new session)**
- `harness.fork.summaryModel` (text, default empty = use account
  default) — "Model for handoff summary. Leave blank to use the
  account's default. Pick a fast model for faster forks."
- `harness.fork.timeoutSeconds` (number, default 60) — "Timeout
  for summary generation."
- `harness.fork.openInNewTab` (bool, default true) — "Open the
  forked session in a new tab. Off = replace current tab."
- `harness.fork.autoArchiveSource` (bool, default false) —
  "After forking, archive the source tab automatically." Off by
  default because users may want both open while comparing.
- `harness.fork.promptTemplate` (textarea, advanced — collapsed
  behind "Advanced" disclosure) — full briefing prompt. Default
  is the v1 template above. Resetting blanks → reverts to default.

All read in backend via `read_glyph_bool_setting` /
`read_glyph_string_setting` / `read_glyph_i64_setting`. Defaults
hardcoded so a missing key never breaks fork.

## UX walkthrough (lazy-user lens, rule 10)

1. User runs `/resume` (or clicks the picker entry point).
2. Picker shows current Glyph-archive + claude-native sections.
3. Each row now has TWO buttons: **Resume** (primary, blue) and
   **Fork** (secondary, ghost style with a "↪" glyph).
4. User clicks Fork. Row shows inline spinner "Generating briefing…"
   The other rows are still clickable.
5. ~5-15s later, the picker fades out and `ForkReviewModal` slides in
   with the editable briefing pre-populated.
6. User skims, edits anything they want, hits **Send to new session**.
7. New tab appears in the strip, focused, with the briefing visible as
   the first user message and a notice on top: "✓ Forked from
   `<shortId>` — briefing sent. Send your next message to continue."
8. User types their next instruction. Normal session flow takes over.

**Edge cases I'm explicitly designing for:**
- Spawn fails (claude not on PATH, account misconfigured): inline red
  error on the row with the actual stderr; user can retry or pick a
  different row.
- Summary timeout: same as spawn failure but with a "Took longer than
  {{timeout}}s — try a faster model in Settings" suffix.
- User closes the review modal without sending: nothing persists;
  briefing is discarded; source session unchanged.
- User clicks Fork on multiple rows quickly: each spawn is
  independent; reviews queue is NOT supported in v1 (second click
  replaces the first review modal — log a warning).
- User clicks Fork on a row whose `claudeSessionId` is null
  (shouldn't be possible for Glyph-archive entries with messages,
  but defensively): Fork button is disabled with a tooltip
  "No claude session ID — can't summarize."

## Security & safety (rule 13)

- **Secrets in briefings.** The summary may quote API keys, tokens,
  or PII that appeared in the original conversation. Mitigations:
  - Review-before-send is the primary defense — user sees the
    briefing in plain text before any new session sees it.
  - Prompt explicitly tells the summarizer to avoid quoting credentials
    or secrets literally (added to v1 template).
  - Log lines redact briefing length but never briefing content.
- **MCP / permission flow.** The summary spawn uses `--print`, so no
  interactive tools fire. AskUserQuestion / ExitPlanMode are not
  invokable; this is fine.
- **Account boundary.** `glyph_claude_command_for(source_account_id)`
  ensures the spawn is billed to and authenticated as the source
  session's account. Cross-account leakage impossible by construction.
- **Process budget.** Each fork = one extra `claude` process for the
  duration of the summary. Timeout enforced (default 60s) so a stuck
  spawn is reaped, not leaked.
- **No new network surface.** Frontend talks to backend via existing
  Tauri invoke; backend talks to `claude` via the same spawn pipeline.
  No new ports, no new HTTP servers.

## Observability (rule 14)

Frontend logs (namespace `[glyph fork]`):
- `[glyph fork] dispatch { sourceUid, sourceClaudeSessionId, account }`
  — when user clicks Fork on a row.
- `[glyph fork] backend invoke glyph_fork_session_summary { model, timeoutSec }`
- `[glyph fork] briefing received { lengthChars, durationMs, modelUsed }`
- `[glyph fork] briefing failed { error }`
- `[glyph fork] review modal opened { briefingLength }`
- `[glyph fork] review edited { fromLength, toLength }` — on each
  textarea change, debounced.
- `[glyph fork] send { briefingLength, newTabUid }`
- `[glyph fork] cancel { reason: 'esc' | 'cancel-button' | 'replaced' }`

Backend logs (`log::info!` / `log::warn!`, namespace `[fork]`):
- `[fork] summary start source_session_id=<shortId> account=<id> model=<name>`
- `[fork] summary spawn ok pid=<pid>`
- `[fork] summary done duration_ms=<n> stdout_bytes=<n> exit_code=<n>`
- `[fork] summary timeout source_session_id=<shortId> after_ms=<n>`
- `[fork] summary failed source_session_id=<shortId> stderr=<truncated>`

Per memory `feedback_observability_first.md`: every step gets a log
the first time it's wired, with actual values, not "X happened."

## Phases / execution order

1. **Backend command** — `glyph_fork_session_summary` in `lib.rs`,
   including settings reads, timeout, log lines. Manual test by
   invoking from the Tauri devtools console with a known archived
   session ID; verify it returns sane briefing text in <20s.
2. **i18n keys** — add EN + HE strings before any UI references them
   so type-checking catches missing keys early.
3. **ForkReviewModal component** — built in isolation first; render
   it from a temporary devtools harness to verify keyboard handling
   and RTL behavior before wiring it into the picker.
4. **ResumePickerModal Fork button** — add the secondary button + the
   spinner/error states. Wire `onFork` + `onForkClaude` props.
5. **App.tsx integration** — implement the handlers, the
   intermediate state, and the new-tab spawn logic. Includes the
   notice on the new tab.
6. **Settings UI** — add the Fork group to the Claude Coverage
   section. Defaults match backend.
7. **QA pass (rule 6)** — see the checklist below.

Each phase is committable on its own.

## Verification checklist (rule 6 — extreme QA)

**Fork (briefing) checks:**
- [ ] Golden path: Glyph-archive entry with full history → Fork →
      review → send → new tab opens with briefing as first message,
      next typed message starts a fresh claude session under the
      same account.
- [ ] Fork from a claude-native entry (no Glyph-side history): briefing
      is generated purely from claude's server-side context; new tab
      opens with the briefing as the first user message.

**Branch (full context) checks:**
- [ ] Branch a Glyph-archive entry: new tab opens immediately with
      sourceId as claudeSessionId; first send appends --fork-session;
      claude returns a new session ID; tab's claudeSessionId updates
      to the new ID; subsequent turns work without --fork-session.
- [ ] Source archive entry is NOT removed after Branch (verifies the
      "preserve as diverge point" requirement).
- [ ] Branching twice from the same source creates two independent
      branches (different new session IDs, both work).
- [ ] Branch from a claude-native entry: same flow; works without
      Glyph-side message history.
- [ ] Branch button is disabled with tooltip when claudeSessionId is
      null on the source.
- [ ] Source session bound to account A, current window default is
      account B: fork respects A (briefing call uses A's
      `CLAUDE_CONFIG_DIR`; new tab carries `accountId: A`).
- [ ] Workspace `cwd` is preserved on the new tab (same project).
- [ ] Briefing has visible secrets (deliberately seed a test
      session): user can scrub them in the review modal before
      sending.
- [ ] Summary timeout: set timeout to 2s in settings, fork a long
      session → timeout error appears inline on the row with the
      "try a faster model" hint.
- [ ] claude not on PATH: backend command returns a clear error;
      frontend surfaces it on the row without crashing.
- [ ] User closes Glyph mid-spawn: spawn is reaped on app exit (Tauri's
      child-process behavior); no orphan claude process on next boot.
- [ ] Hebrew UI: all new strings are translated; RTL alignment correct
      in the picker row, review modal, and notice on the new tab.
- [ ] Logs: every namespaced line above appears in the dev console /
      Rust log output during a fork flow.
- [ ] Settings persistence: change the timeout / template, restart
      Glyph, change persists.
- [ ] Reset-to-default on the prompt template restores the v1 string.
- [ ] Regression: existing `/resume` flow (Glyph-archive and
      claude-native) still works unchanged.

## Open questions (escalate if hit during implementation)

1. ~~Does `claude --print --resume <id> -p "..."` work today?~~
   Resolved 2026-05-24. `-p` IS `--print` (boolean); prompt goes to
   stdin per existing Glyph spawn pattern. ALSO discovered native
   `--fork-session` flag, which is now its own first-class action
   (Branch).
2. Should `harness.fork.openInNewTab=false` (replace current tab) be
   exposed at all? Risk: user accidentally drops the current tab's
   in-flight work. Recommendation: keep the setting but default to
   `true`, and the off-path requires an "Are you sure?" confirm
   before replacing a tab with messages.
3. Should we emit a `glyph:fork-complete` event from the backend so
   future automation (cron / scripted forks) can hook in? Probably
   yes, low cost. Will include in Phase 1.
4. Does `--fork-session` on the SECOND user message (not the first)
   work correctly when the source session has multiple turns of
   history? Per the help text it should — `--fork-session` says
   "when resuming, create a new session ID" — but I'll verify at the
   end of Phase 1 once the spawn path is wired.

## Cost note (rule 8)

Zero new third-party fees. Each fork = one extra `claude --print`
invocation, which consumes the user's existing Claude Code subscription
tokens (or API credit, depending on their account). Rough estimate:
~5-15K input tokens (loaded context) + ~400 output tokens per fork.
On Pro/Max plans this is well within plan budgets for normal use; on
API-key accounts users will see it as a small extra spend per fork.
Surfaced in the settings copy so the user knows what they're paying.
