# PR1 — Multi-account spike harness

Standalone harness for the four PR1 hypotheses from `_plans/2026-05-17-glyph-multi-account.md`. Lives outside the Glyph build deliberately — these are platform-truth experiments, not product code.

## Hypotheses

- **H1** — Two concurrent `claude -p` spawns against the SAME `CLAUDE_CONFIG_DIR` corrupt `.credentials.json` (refresh-token race).
- **H2** — Two concurrent `claude -p` spawns against DIFFERENT `CLAUDE_CONFIG_DIR`s are safe.
- **H3** — `claude auth login --claudeai` browser callback honors the pinned `CLAUDE_CONFIG_DIR` (writes credential into the pinned dir, not `~/.claude/`).
- **H4** — Anthropic ToS permits running multiple paid subscriptions concurrently from one client (specifically: personal Pro/Max + employer Console seat).

## Scripts

- `h1-safe.ps1` — same-configDir concurrent spawn, no rotation forced. Safe to run any time.
- `h1-rotation.ps1` — forces token expiry to provoke concurrent rotation. **Risky** — can invalidate refresh token. Requires backup + restore plan.
- `h2.ps1` — different-configDir concurrent spawn. Needs two logged-in accounts.
- `h3.ps1` — observes where `claude auth login` writes credentials when `CLAUDE_CONFIG_DIR` is set. Needs interactive OAuth completion.

## Safety rules (rule 13)

- All scripts BACK UP `$env:USERPROFILE\.claude\.credentials.json` before any test that could touch credential state.
- Backups go to `_plans/spike/2026-05-17-multi-account-race/backup/` with timestamped filenames. **Backups are gitignored and never committed.**
- Logs NEVER contain token values — only key names, file sizes, and hashes.
- Test prompts are kept short (`"say only the word PING and nothing else"`) to minimize rate-limit consumption.
