---
project: Glyph
date: 2026-05-21
status: card polish shipped 2026-05-30 (commits f761bbf, ba18a05, 648e730); upstream feature request still outstanding
parent: (none — small UX polish + upstream ask)
phase: standalone
duration: ~1 day for the card polish; upstream ask is fire-and-forget
authors: Yoav, Claude (Opus 4.7)
---

# Thinking-redaction card polish + upstream feature request

## What ships

Two deliverables, separate and parallel:

1. **Card polish.** Rewrite the redacted-thinking placeholder copy so a non-technical user understands why thinking is hidden, without dragging the user through CLI flag names. Remove the production string that promises a v0.2 PTY toggle (we have decided not to ship that toggle). Keep a small "Why technically?" disclosure for power users who do want the flag-level detail. Both `en` and `he`.
2. **Upstream feature request.** File an issue with Anthropic asking for plaintext thinking content in `--output-format stream-json` for authenticated third-party clients (or a per-user `~/.claude/settings.json` opt-in). Fire-and-forget. Tracking link saved in this plan.

## Why we are not shipping a Visible / PTY-for-chat toggle

Decided 2026-05-21 after code audit. The plan to ship a per-conversation Visible toggle routing chat through PTY was rejected because it structurally reintroduces the per-tab Chat ↔ Raw CLI bifurcation that `src/App.tsx:10037-10041` already labels as "the wrong design" and that Yoav already tore out. The current product principle, stated in code at `src/App.tsx:19621`, is: *"No --print, no --output-format. The PTY is the UI."* PTY is reserved for transient one-off REPLs (`/login`, `/rewind`, `/remote-control`) via `TransientPtyModal`, not for chat.

The backend (`src-tauri/src/lib.rs:827-844`) is already forward-compatible: if Anthropic ever emits plaintext thinking inside the existing `thinking` content block, Glyph renders it with zero code change. So the right move today is to make the placeholder more honest about the constraint and lean on Anthropic to lift it upstream.

## Scope guardrails

- No backend changes. The Rust thinking-block parser at `src-tauri/src/lib.rs:827-844` stays as-is. Forward-compatibility is already there.
- No new settings rows. The Settings audit below explains why (rule 15).
- No new components. Edit `ThinkingBubble` (`src/App.tsx:3305`) in place, add a `<details>` disclosure for the technical body, that is it.
- No feature flag. The placeholder is the placeholder; there is no toggle to gate.
- i18n: both `en` and `he` strings updated in the same change. No English-only intermediate state.

## Acceptance criteria

- Opening the redacted thinking card shows plain-language copy explaining that Claude's reasoning is hidden when Glyph runs Claude in scripted mode, without naming any CLI flag in the main body.
- A small "Why technically?" disclosure (collapsed by default) inside the same card, when opened, shows the flag-level explanation for power users.
- No production string anywhere references "v0.2 toggle", "planned toggle", "Raw-CLI", or any unshipped feature.
- Hebrew copy passes a self-review against the hebrew-content-writer rules (formal register, no AI-tells, correct gender-neutral form).
- The redacted card looks unchanged visually except for the body text. Same layout, same affordances, same icon, same expand/collapse behavior.
- Opening the inner "Why technically?" disclosure logs `[glyph thinking-card] why opened` per the observability rule.
- An issue or feature request exists in Anthropic's public tracker (or has been emailed to a known Anthropic contact, whichever route Yoav prefers) asking for plaintext thinking in stream-json. Tracking link captured in this plan as a post-action edit.

## Architecture

### Frontend changes

One file, one component:

- `src/App.tsx`, function `ThinkingBubble` (line 3305-ish). The `isRedacted` branch (lines 3387-3397) is the only block that changes. Wrap the existing two-paragraph body in a new structure:
  - Top: one short, plain-language paragraph (new i18n key `thinking.redactedPlain`).
  - Below: a `<details>` element labelled "Why technically?" (new key `thinking.redactedWhyToggle`). When opened, render the existing flag-level explanation (replacing the current `redactedBody1Prefix/Suffix` and `redactedBody2` content with revised strings that drop the v0.2-toggle promise).
- Add a `console.info('[glyph thinking-card] why opened', { messageId })` on the `<details>` `onToggle` when it opens. Per the observability rule.

### i18n changes

- `src/i18n/locales/en.ts` and `src/i18n/locales/he.ts`, namespace `chat`, sub-key `thinking`:
  - Add: `redactedPlain` (the new one-paragraph plain-language body).
  - Add: `redactedWhyToggle` ("Why technically?" / equivalent in he).
  - Revise: `redactedBody1Prefix`, `redactedBody1Suffix`, `redactedBody2`. Remove the "v0.2 toggle" sentence. Keep the empirical-verification note (it is useful context for a developer reading the disclosure).
  - Revise: `redactedPreview`. Drop the `--print` reference. Use plain-language equivalent.
- No backend strings touched.

### Proposed copy (subject to one tightening pass before commit)

English `redactedPlain`:
> Claude reasoned about this question before answering, but Glyph runs Claude in scripted mode and the reasoning is not exposed to scripted clients. Only an encrypted signature reaches Glyph, so the actual thinking cannot be shown here.

English `redactedWhyToggle`:
> Why technically?

English revised disclosure body (replaces current `redactedBody1*` + `redactedBody2`):
> The Claude CLI redacts the `thinking` content block when running with `--output-format stream-json`. Even `--include-partial-messages` does not expose the body (verified empirically). The redaction is enforced on the CLI side, not in Glyph. Plaintext thinking is only available in interactive terminal mode, which Glyph deliberately does not use for chat: Glyph's design is to wrap Claude with its own UI, not to embed a terminal in the chat surface. A feature request to expose plaintext thinking in stream-json is open upstream with Anthropic.

Hebrew copy: Yoav owns the final pass (he is the native speaker per memory and the project follows the hebrew-content-writer rules). I will draft a literal translation, he sharpens it.

## UX (rule 16)

- Card stays visually identical when collapsed.
- Expanded card shows the plain-language paragraph immediately, with the "Why technically?" disclosure underneath in a smaller / lower-contrast row, signalling optional.
- Inner disclosure uses the same `<details>` pattern already in use for the outer thinking expander. No new affordance to teach the user.
- No badges, no toasts, no callouts. The card is informational only.

## Settings audit (rule 15)

Considered and **explicitly rejected** adding any Settings entry for this feature.
- We deliberately are not exposing a toggle. Adding a Settings row would imply a knob the user can turn.
- The Defaults section is reserved for per-session defaults that have a runtime effect (model, etc.). Thinking visibility has no runtime effect today.
- If Anthropic ships plaintext thinking in stream-json later, Glyph will render it automatically. No setting needed at that point either.

## Security (rule 13)

- No new attack surface. No new IPC, no new commands, no new spawned processes.
- The disclosure body explains the redaction is enforced upstream, which is accurate. We are not making any new security claim.
- No new logs that include user content.

## Observability (rule 14)

- One new log line: `console.info('[glyph thinking-card] why opened', { messageId })` when the inner `<details>` is expanded.
- No new backend logs required (no backend changes).

## Upstream feature request

Fire-and-forget. Yoav files (he owns the Anthropic-facing comms). Suggested body, terse:

> Title: Expose plaintext extended-thinking content in `--output-format stream-json` for authenticated third-party clients
>
> Today, in `claude --print --output-format stream-json`, the `thinking` content block carries an encrypted `signature` but no plaintext `thinking` text. `--include-partial-messages` does not change this. The redaction is the right default for unauthenticated scripted access, but it blocks legitimate third-party Claude Code UIs from showing the reasoning that the official CLI's interactive mode shows.
>
> Request: an opt-in mechanism (either a per-user flag in `~/.claude/settings.json`, or a CLI flag like `--include-thinking-plaintext` gated by login state) that lets a logged-in user see their own extended-thinking content in the stream-json output of their own sessions.
>
> Use case: Glyph (https://github.com/<org>/glyph) is a third-party UI that wraps `claude --print --output-format stream-json` to render chat with its own design system. Today it shows a placeholder where thinking would otherwise appear. Lifting the redaction for the user's own authenticated session would let Glyph (and other similar clients) match the official interactive UX.

Yoav captures the resulting URL back in this plan as a "Tracking" section once filed.

## Out of scope

- Any per-conversation Visible toggle (rejected, see "Why we are not shipping" above).
- Any per-message "re-ask to see reasoning" button using `TransientPtyModal` (rejected because the re-asked turn is not the original turn and the caveat would confuse lazy users).
- Backend changes.
- Settings additions.
- Adding new tests. The thinking-redaction path has no new logic to test. (If a Hebrew-translation or i18n-key smoke test exists in the test suite, the new keys naturally show up in it.)

## Alternatives rejected

- **Visible per-conversation toggle (PTY-for-chat).** Rejected: reinstates the Chat ↔ RawCLI bifurcation already removed by design.
- **Transient-PTY peek button per message.** Rejected: re-asks the question rather than recovering the original turn's thinking; double-spend; misleads lazy users.
- **Anthropic API direct, bypass CLI.** Rejected: throws away every Claude Code tool wrapper. Different product.
- **Best-effort TUI parsing.** Rejected: fragile, breaks on every minor CLI redesign.

## Tracking

- Anthropic feature request URL: _not yet filed; Yoav owns_

## Shipped

Card polish landed across three commits, with the work bundled into broader changes:

- `f761bbf` `fix(rtl,i18n): per-line direction on multi-line bubbles + extract hardcoded strings` — `ThinkingBubble` redacted branch rewrite (plain paragraph + "Why technically?" disclosure + per-paragraph dir + observability log), initial EN and HE i18n keys.
- `ba18a05` `feat(qa): type-safety, observability, tests, CI, theme correctness, dep pinning` — this plan file.
- `648e730` `feat(perf): ship Phase 1 startup-timing instrumentation` — Hebrew copy revisions from the hebrew-content-writer pass (אבל → אך, הגיעה → מגיעה, בהרצה עם → בעת הרצה עם, בקשה לפיצ׳ר → בקשת פיצ׳ר, second `חשיבה גלויה` → `תוכן החשיבה`).

Outstanding, deferred to Yoav:

- File the Anthropic feature request (draft body in the "Upstream feature request" section above).
- Optionally annotate `f761bbf` via `git notes` so the thinking-card change is findable by topic in git history (the commit subject does not mention thinking).

## Open questions

- None. This plan is intentionally small. Any new question that comes up during the copy-tightening pass gets resolved inline, not by reopening the plan.
