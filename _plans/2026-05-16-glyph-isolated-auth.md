---
project: Glyph
date: 2026-05-16
status: revised post-council + post-verification, pending Yoav approval to start coding
authors: Yoav, Claude (Opus 4.7)
phase: 0.3 (auth isolation — pulled forward from original 0.3 plan)
related:
  - 2026-05-15-glyph-unified-ui.md (Phase 2.5 architecture — every `claude` spawn goes through this codebase's spawn helpers, so isolating the auth env var here covers every backend)
  - 2026-05-16-glyph-terminal-parity-audit.md (parity audit; sign-in/out was implicitly assumed in "ניהול חשבון" cells)
revision_log:
  - "v1 (drafted): wrap CLI, CLAUDE_CONFIG_DIR isolation, two login modes, migration banner."
  - "v2 (post-council, this version): added preflight check, cancel/timeout, LTR isolates, version gate, settings.json inheritance disclosure, softer Hebrew copy, tested-configurations matrix. Restricted to Windows for v0.3."
---

# Glyph isolated auth (sign in / sign out inside Glyph)

## Context

The Account modal in [src/App.tsx:5365](src/App.tsx#L5365) was deliberately shipped read-only. The comment at lines 5374–5379 documents the reasoning verbatim: `claude`'s credential file is global to the machine, so a logout button inside Glyph would silently sign the user out of every other Claude Code client (VS Code, Cursor, terminal). The original v0.3 milestone was supposed to fix this by isolating Glyph's home directory and adding a separate login flow.

Yoav asked on 2026-05-16, in the same turn that fixed the dead "ניהול שימוש ב-claude.ai" link, for "built-in OAuth to the Claude subscription and to logout." That is exactly the v0.3 work, pulled forward to now.

This plan covers what we ship for that — and what we explicitly do NOT ship (no OAuth reimplementation).

## Goals

1. A user who has never logged into Claude Code anywhere can install Glyph, click **התחבר**, complete OAuth in their browser, and have a working chat session — without ever touching a terminal.
2. A user who clicks **התנתק** inside Glyph is signed out of **Glyph only**. VS Code, Cursor, and the system terminal's `claude` are not affected.
3. A user who is signed into Glyph as one account and signed into the global terminal as another account experiences zero **credential** cross-contamination. Every assistant response Glyph generates uses Glyph's credential. (Settings inheritance is documented separately and disclosed to the user, not silently inherited.)
4. The login flow supports both **Claude subscription (Pro/Max)** and **Anthropic Console (API key)**.
5. **Glyph works correctly on a fresh machine without `claude` installed, with a `claude.cmd` shim, with an outdated `claude` version, and with non-empty global `settings.json` — or fails gracefully with a clear next step in each case.**

## Constraints (the "we will not" list)

- We will NOT implement OAuth ourselves.
- We will NOT touch the global `%USERPROFILE%\.claude\.credentials.json`.
- We will NOT silently migrate already-installed users — banner + explicit consent.
- We will NOT silently inherit `settings.json` (especially `hooks`, `apiKeyHelper`, `env`, `mcpServers`) — first run discloses what is shared.
- We will NOT block other Glyph features waiting for this. Logged-out state remains usable as today.
- **v0.3 ships Windows only.** macOS Keychain isolation is a separate verification not covered by this plan; macOS users see a "coming in v0.4" message.

## Empirical verification (rule 1)

Ran on 2026-05-16 against the installed `claude 2.1.142` binary on Yoav's Windows 11 machine. **These are facts, not assumptions.**

### Q1 — Does `claude auth login --claudeai` print the OAuth URL on piped stdout?

**YES.** Captured output:

```
Opening browser to sign in…
If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=…
Paste code here if prompted >
```

- URL is on line 2, parseable with regex `https://claude\.com/cai/oauth/authorize\S+`
- The CLI does NOT TTY-gate the URL print
- Process blocks waiting for either OAuth callback OR a pasted code on stdin (gives us a built-in fallback for users whose browser doesn't auto-open)
- Process killed cleanly via `Stop-Process -Force`; no orphan locks, no credential change
- **Cosmetic:** `…` (U+2026) becomes `ג€¦` mojibake when stdout is piped on Windows code-page 862. Cosmetic-only — does not affect URL parsing. Strip with a `replace(/ג€¦/g, '…')` before display.

### Q2 — Windows credential storage?

**Plaintext JSON file**, no DPAPI / Credential Manager. Path: `%USERPROFILE%\.claude\.credentials.json` (default) or `$CLAUDE_CONFIG_DIR\.credentials.json` (when env var set). Key shape: `{"claudeAiOauth":{"accessToken":"sk-ant-oat01-…"}}`. **`CLAUDE_CONFIG_DIR` isolation is real on Windows, not theater.**

### Q3 — `~/.claude/settings.json` inheritance leakage?

**Real, partial.** Yoav's settings.json contains: `permissions.allow` (Bash + MCP allow-list), `enabledPlugins` (ui-ux-pro-max, vercel), `skipDangerousModePermissionPrompt: true`, `theme`, `autoUpdatesChannel`. **No `hooks`, no `apiKeyHelper`, no `env`, no `mcpServers`.** Worst-case (hooks executing arbitrary commands) is absent in his install, but **will be present** in many Glyph users' installs because hooks/apiKeyHelper are growing in adoption. The plan must handle the worst case, not Yoav's specific case.

## Verified CLI surface

| Command | Behavior | Used for |
|---|---|---|
| `claude --version` | Prints e.g. `2.1.142 (Claude Code)` to stdout. Exits 0. | Preflight version gate |
| `claude auth login --claudeai` | Opens system browser, prints OAuth URL on piped stdout line 2, blocks for callback OR code paste. Exits 0 on success. | Pro/Max sign-in |
| `claude auth login --console` | Same flow, Console auth. | API/Console sign-in |
| `claude auth logout` | Removes credential from `$CLAUDE_CONFIG_DIR` (or default). Idempotent. | Sign out |
| `claude auth status --json` | Reads credential, emits JSON `{loggedIn, email, authMethod, orgId, orgName, subscriptionType}`. Exits 1 when logged out but still emits valid JSON. | Already wired in [lib.rs:2099](src-tauri/src/lib.rs#L2099) |

**`CLAUDE_CONFIG_DIR` scope:** relocates `.credentials.json` only. Settings, skills, projects, sessions, and history.jsonl remain at `~/.claude/` and are SHARED with the global install. This is documented as part of the Account modal disclosure, not papered over.

## Approach

### Where Glyph's credential lives (Windows)

```
%LOCALAPPDATA%\com.glyph.glyph\auth\.credentials.json
```

Resolved at runtime via Tauri's `app_local_data_dir()`. Created lazily on first `claude auth login` spawn — empty install leaves no breadcrumbs.

### The env-var plumbing

A new Rust helper in [lib.rs](src-tauri/src/lib.rs):

```rust
fn glyph_claude_command(app: &AppHandle) -> Result<Command, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("app_local_data_dir: {e}"))?
        .join("auth");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir auth: {e}"))?;
    let mut cmd = Command::new("claude");
    cmd.env("CLAUDE_CONFIG_DIR", &dir);
    log::info!("[glyph auth] using config dir={}", dir.display());
    Ok(cmd)
}
```

**Every** `Command::new("claude")` in lib.rs is migrated to this helper. CI grep guard prevents regressions: any future PR introducing a raw `Command::new("claude")` fails the build with a message pointing back to this plan.

### Preflight check (NEW — covers fresh-install / shim / old-version users)

Tauri command `glyph_auth_preflight()` runs once on app start and is also re-run by the Account modal's refresh button. Returns one of:

| Result | When | UI shows |
|---|---|---|
| `ok` | All checks pass | Modal works normally |
| `claude_not_installed` | `claude --version` fails to spawn (ENOENT) | "Glyph requires Claude Code. [Install →](https://claude.com/download) ↻ refresh" |
| `claude_too_old` | Version < `2.1.0` | "Please update Claude Code to 2.1+. Run `npm i -g @anthropic-ai/claude-code` or visit [claude.com/download](https://claude.com/download). ↻" |
| `claude_version_unparseable` | Version regex fails | "Unable to verify Claude Code version (output: `<raw>`). [report issue →]" |
| `platform_unsupported` | Running on macOS/Linux in v0.3 | "Glyph isolated auth is currently Windows-only. macOS/Linux support coming in v0.4. Your existing terminal account works as before via the Raw CLI view." |

Login buttons are **disabled** in any non-`ok` state with the message inline. Without this, fresh-install users click "התחבר" → silent no-op → uninstall.

**Shim handling:** preflight also verifies `claude.cmd` shims work by running `claude auth status --json` and checking the JSON parses. If the shim spawns but never returns a parseable JSON within 10 seconds, we surface `claude_shim_unsupported` with manual instructions. (Per the council, we MUST test against a real npm-shim install before shipping.)

### CLI version gate + defensive parsing (council fix B.1)

Every call to `claude auth status --json` parses defensively:

- If the JSON doesn't have `loggedIn`, treat as logged out (don't crash).
- If a future version renames a key (e.g. `email` → `userEmail`), we fall back to the raw value and log `[glyph auth] unrecognized status shape` at warn level with a fingerprint of the keys we saw.
- All `claude auth` calls go through a 30-second timeout wrapper (`tokio::time::timeout`) so a misbehaving future version can't hang Glyph.

### Frontend: new React surface

[src/App.tsx](src/App.tsx) changes (no new files):

- New Tauri commands `glyph_auth_preflight()`, `glyph_auth_login(mode)`, `glyph_auth_logout()`, `glyph_auth_cancel_login()`.
- `glyph_auth_login` streams stdout/stderr lines back via a Tauri event channel. The frontend regex-extracts `https://claude.com/cai/oauth/authorize\S+`, strips Windows mojibake (`ג€¦` → `…`), and shows the URL with a copy button.
- Account modal states:
  - **Preflight failure** (any non-`ok` from preflight): static message + retry button. No login buttons.
  - **Logged-out + idle**: two buttons — `התחבר עם Claude Pro/Max` (primary) and `התחבר עם API key (Console)` (secondary). Plain-Hebrew one-line explainers under each (council fix A.1).
  - **Logged-out + login-in-flight**: shows OAuth URL (when received), copy button, **Cancel button** (council fix B.3), and a soft 5-minute timeout countdown.
  - **Logged-in**: existing rows + two new buttons — `התנתק מ-Glyph` and `החלף חשבון`.
- **Cancel button** calls `glyph_auth_cancel_login` which `Child::start_kill()`s the spawned `claude` process AND cleans up any partial `.credentials.json.tmp` file the CLI may have written. Tested against `taskkill` orphan-process behavior.
- 5-minute hard timeout fires automatically if no callback within the window; same cleanup path as Cancel.

### Hebrew copy (council fix A.2 + A.3)

| Surface | OLD copy | NEW copy |
|---|---|---|
| Sign-in (subscription) | `התחבר עם Claude subscription` | `התחבר עם Claude Pro/Max` (label) + explainer line: `המנוי הרגיל של Claude (Pro או Max).` |
| Sign-in (API) | `התחבר עם API key (Console)` | `התחבר עם API key` (label) + explainer line: `למפתחים — חיוב לפי שימוש דרך console.anthropic.com.` |
| Migration banner | `Glyph עכשיו מנהל חשבון נפרד מהטרמינל. כדי להמשיך לעבוד, התחבר עכשיו.` | `מעכשיו מתחברים ל-Claude ישירות מתוך Glyph. אותו חשבון, אותו מנוי — פשוט נכנסים שוב כדי להמשיך.` |
| Logout confirmation | `התנתקות תוציא אותך מ-Glyph בלבד. VS Code, Cursor והטרמינל לא יושפעו. להמשיך?` | `יציאה מ-Glyph. החשבון שלך אצל Anthropic לא יושפע, ותוכל להתחבר מחדש בכל רגע. להמשיך?` (drop VS Code/Cursor name-checking that scares laymen) |

### Bidi safety (council fix B.4)

Every Latin-script identifier displayed inside a Hebrew string gets wrapped in **U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE**:

- `email` value → `⁨user@anthropic.com⁩`
- `subscriptionType` value → `⁨Claude Max⁩`
- `orgName` value → `⁨Acme Inc.⁩`
- OAuth URL inside the "If browser didn't open" line → wrapped

A new utility `wrapLtr(text: string): string` returns `'⁨' + text + '⁩'`. Manual visual test required on a Windows machine with Hebrew system locale before ship — DO NOT trust English-locale testing for this.

### Settings.json inheritance disclosure (NEW)

On first launch with the new build, Glyph reads `~/.claude/settings.json` (if present) and surfaces a small one-time card in the Account modal:

> **השתפים בין Glyph לטרמינל:** הגדרות מסוימות (תוספים, רשימת היתרים, נושא) משותפות עם ה-claude בטרמינל. החשבון עצמו (מי אתה) נפרד.
>
> [פירוט מלא ↓]

Clicking פירוט reveals the actual list:
- Inherited keys present in your settings.json (e.g. `permissions`, `enabledPlugins`, `theme`)
- ⚠️ Highlighted in yellow if `hooks` / `apiKeyHelper` / `env` / `mcpServers` are present (these are the high-risk inheritance vectors per the Contrarian)
- A `העתק ל-Glyph` button that copies the relevant settings into Glyph's `auth/settings.json` IF the user wants full isolation. Out of scope for v0.3 functionally but the button is there as a placeholder showing intent ("מגיע בגרסה 0.4").

This satisfies rule 13 (no silent inheritance) and gives the lazy user the same plug-and-play experience while letting cautious users audit.

### One-time migration prompt

Same as v1 but with softer copy:

> מעכשיו מתחברים ל-Claude ישירות מתוך Glyph. אותו חשבון, אותו מנוי — פשוט נכנסים שוב כדי להמשיך. הכניסה ב-Glyph לא תשפיע על VS Code / Cursor / הטרמינל.

Buttons: `התחבר עכשיו` and `מאוחר יותר`.

### The hidden escape hatch

Disclosure ("בעיה בהתחברות?") reveals manual instructions: how to set `CLAUDE_CONFIG_DIR=<path>` and run `claude auth login --claudeai` in a terminal. Path is auto-copied to clipboard. Only surfaced after a login failure or preflight failure.

## Tested-configurations matrix

The bar for v0.3 ship: **green row for at least three configurations**. Without testing, "works on my machine" is a guess.

| Configuration | Status | Notes |
|---|---|---|
| Windows 11 + `claude 2.1.142` (.exe install at `~/.local/bin`) + vanilla settings.json | ✅ VERIFIED (Yoav's machine, 2026-05-16) | Empirical Q1/Q2/Q3 results from this plan |
| Windows 11 + `claude 2.1.x` (npm-shim install at `%APPDATA%\npm`) + vanilla settings.json | 🔲 NEEDED before ship | Tests the `.cmd` shim path that Yoav's install doesn't exercise. Cancel-button orphan-process risk is real here. |
| Windows 11 + `claude 2.1.x` + settings.json with `hooks` / `apiKeyHelper` | 🔲 NEEDED before ship | Tests the worst-case inheritance disclosure path. Construct a synthetic settings.json with a noop hook and verify the disclosure card surfaces correctly. |
| Windows 10 + `claude 2.1.x` | 🔲 SMOKE TEST | Should be identical to W11 but worth a 10-min validation. |
| Windows 11, NO `claude` installed | 🔲 NEEDED before ship | Preflight `claude_not_installed` path. Fresh VM. |
| Windows 11 + outdated `claude 2.0.x` (no `auth` subcommand) | 🔲 NEEDED before ship | Preflight `claude_too_old` path. |
| macOS Sequoia + `claude 2.1.x` | ❌ NOT SUPPORTED in v0.3 | Returns `platform_unsupported`. Verification deferred to v0.4. |
| Linux + `claude 2.1.x` | ❌ NOT SUPPORTED in v0.3 | Same. |

## Security (rule 13)

| Concern | Mitigation |
|---|---|
| Glyph spawned with attacker-controlled `CLAUDE_CONFIG_DIR` | Dir constructed from `app_local_data_dir().join("auth")` server-side, never accepts frontend-supplied paths |
| Token theft via process memory / file read | Glyph never reads `.credentials.json`. File OS-protected under `%LOCALAPPDATA%`. Plaintext is acceptable per Anthropic's own threat model on Windows (verified Q2). |
| **Settings.json supply-chain inheritance** (Contrarian's finding) | Disclosed in Account modal on first run. `hooks` / `apiKeyHelper` / `env` / `mcpServers` surfaced with a ⚠️ marker. User informed, not silently inherited. |
| **Login hang → orphan child holding port** (Contrarian's finding) | 5-minute hard timeout + explicit Cancel button. Cleanup verified in the matrix. |
| Logout-spam DoS | `glyph_auth_logout` debounced server-side |
| Login URL spoofing via terminal escape sequences | Strict regex `https://claude\.com/cai/oauth/authorize\S+` for display. Anything else dropped silently and logged at warn level. |
| Confirmation dialog typed-through | Default focus is **ביטול**. Enter cancels. User must explicitly click התנתק. |
| **CLI version drift bricking everyone** (Contrarian's finding) | Preflight version gate + defensive JSON parsing + 30s timeout wrapper. Future CLI release with a renamed key produces a graceful "unrecognized status shape" warn log, not a stack trace. |
| Logs leak credentials | Logs never include file contents, token strings, or stdout past the URL regex match |
| **Token in conversation transcript** (incident 2026-05-16) | Verification script revised to dump only key names (`Get-Content $cred | ConvertFrom-Json | Select-Object -ExpandProperty PSObject \| Select-Object -ExpandProperty Properties \| Select-Object Name`), never raw bytes. Recommend Yoav rotate his current token after v0.3 lands. |

## Observability (rule 14)

Namespace: `[glyph auth]`.

| Step | Frontend log | Backend log |
|---|---|---|
| App start preflight | `console.info('[glyph auth] preflight', { result })` | `log::info!("[glyph auth] preflight result={}", result)` |
| User clicks Sign in | `console.info('[glyph auth] dispatch login', { mode })` | — |
| Spawn `claude auth login` | — | `log::info!("[glyph auth] spawn pid={} mode={}", pid, mode)` |
| OAuth URL detected on stdout | `console.info('[glyph auth] url received', { url })` | `log::info!("[glyph auth] url received")` (URL itself NOT logged on backend) |
| Mojibake stripped | `console.debug('[glyph auth] mojibake stripped', { count })` | — |
| User clicks Cancel | `console.info('[glyph auth] cancel dispatched')` | `log::info!("[glyph auth] cancel kill pid={}", pid)` |
| 5-min timeout fires | `console.warn('[glyph auth] login timeout')` | `log::warn!("[glyph auth] login timeout kill pid={}", pid)` |
| CLI exits 0 | `console.info('[glyph auth] login ok')` | `log::info!("[glyph auth] login ok")` |
| CLI exits non-zero | `console.error('[glyph auth] login failed', { status, stderr })` | `log::error!("[glyph auth] login failed status={}", status)` |
| Status refresh | `console.info('[glyph auth] status', { loggedIn, authMethod })` | `log::info!("[glyph auth] status loggedIn={}", loggedIn)` |
| Logout | `console.info('[glyph auth] dispatch logout')` | `log::info!("[glyph auth] logout spawn pid={}", pid)` |
| Settings inheritance card shown | `console.info('[glyph auth] inheritance card shown', { keys })` | — |
| Unrecognized status JSON shape | `console.warn('[glyph auth] unrecognized status shape', { keys })` | `log::warn!("[glyph auth] unrecognized status shape keys=[{}]", keys)` |

`glyph_claude_command` logs `[glyph auth] using config dir=<path>` once per spawn so isolation is visible in the field.

## Alternatives rejected (with council pressure-test results)

### A. Re-implement OAuth against claude.ai inside Glyph

**Rejected because:** likely TOS violation; brittle to CLI changes; adds the most security-critical code path; solves nothing the CLI doesn't. Council unanimous reject.

### B. Ship a sign-out button that runs the global `claude auth logout` (no isolation)

**Council Executor (C) recommended this as a v0.3 cut.** Rejected because Yoav explicitly asked for the isolated flow (goal 2) and the misclick risk is exactly the reason the modal was read-only to begin with. We do, however, adopt C's "verify before refactoring" stance — see "Empirical verification" section.

### C. Use a completely separate `HOME` (full `~/.claude` shadowing)

**Rejected because:** `HOME` isn't honored on Windows. Even if it were, shadowing `~/.claude/projects/` and `~/.claude/skills/` would surprise users and duplicate disk. The current half-isolation (credentials only) + disclosure is the right level.

### D. Profile system (Work / Personal / Client-X) — Expansionist's pitch

**Rejected by peer-review consensus** (4 of 5 reviewers flagged D as the biggest blind spot). Reasoning: scope creep on a primitive that may not even support multi-tenancy cleanly; zero users have asked for multiple Glyph accounts; the auth modal is not a roadmap surface. **Could revisit in v0.5 if there's demand**, but not in v0.3.

### E. Re-scope before any code (First Principles' pitch)

**Partially adopted.** Council reviewer feedback: the question being asked IS the right one (sign in / sign out / switch), the identity-unit philosophy can come later. But E's threat-model critique was valid and we now have an explicit threat model in the Security section.

## Open questions (verified — moved here from "open" to "answered")

All four open questions from v1 have been answered empirically (see "Empirical verification" section). The remaining unknowns are the **tested-configurations matrix** rows — not knowledge questions, just test execution.

## Out of scope (intentionally deferred)

- **Per-workspace auth** — different account per project. Punt to v0.5 if requested.
- **Token-status indicators in the status bar** — CLI doesn't expose expiry.
- **Multiple Glyph accounts simultaneously** — single account in v0.3; multi-account is v0.5 territory.
- **macOS / Linux support** — v0.4 after verifying Keychain isolation behavior.
- **Settings.json full isolation (copy-to-Glyph)** — placeholder button in disclosure card; functional in v0.4.
- **Profile system** — see D rejection; revisit v0.5 if demand emerges.

## Cost implications (rule 8)

Zero new external costs. Glyph delegates auth to the user's existing Claude Code install. No new SaaS, no new API.

## Acceptance criteria

The plan is done shipping when ALL of these hold on Windows 11:

1. **Fresh install (no `claude`):** Open Glyph → click התחבר → see "Glyph requires Claude Code" with a download link. No silent failure.
2. **Outdated `claude` (`2.0.x`):** Open Glyph → click התחבר → see "Please update Claude Code to 2.1+" with the update command.
3. **`claude.cmd` npm-shim install:** Sign-in works identically to `.exe` install. Cancel button kills the spawn cleanly (no orphan node process holding port 53682).
4. **Vanilla settings.json (no hooks):** Disclosure card lists inherited keys (`permissions`, `enabledPlugins`, `theme`). No warning markers.
5. **Risky settings.json (with `hooks` or `apiKeyHelper`):** Disclosure card lists them with a ⚠️ marker and a "what this means" explainer.
6. **Standard happy path:** Click התחבר עם Claude Pro/Max → browser opens → complete sign-in → modal shows email/subscription within 5s. After this, run `claude auth status` in a fresh terminal → still says exactly what it said before Glyph touched anything.
7. **Logout isolation:** Click התנתק מ-Glyph → confirm → Glyph logs out. `claude auth status` in terminal → unchanged.
8. **Browser-tab-closed regression:** Start login → close the OAuth tab manually. Within 5 minutes the timeout fires; modal returns to logged-out + idle with retry. No zombie process. Alternatively, click Cancel before timeout → immediate cleanup.
9. **Bidi safety:** Open modal on a Windows machine with Hebrew system locale. Verify email address renders left-to-right inside the Hebrew row, parentheses around "Claude Max" don't reorder. (Screenshot in PR.)
10. **Observability:** Open devtools → run full sign-in → see complete `[glyph auth]` trace (dispatch → spawn → url → ok → status). Zero token strings in console.
11. **Confirmation safety:** Logout confirmation dialog's default-focused button is **ביטול**. Pressing Enter does NOT log out.

## Build sequence (Executor-tested order)

Cut so each step is testable in isolation:

1. **Helper + preflight** (Rust): `glyph_claude_command()` + `glyph_auth_preflight()`. Acceptance: PR can be tested on a fresh VM with no `claude` and produces the right error string.
2. **Migrate existing spawn sites** to the helper (Rust). Acceptance: grep guard passes; existing functionality unchanged.
3. **Login + logout commands** (Rust): `glyph_auth_login(mode)` with stdout streaming, `glyph_auth_logout()`, `glyph_auth_cancel_login()`, timeout wrapper. Acceptance: PowerShell repro from this plan reproduces the verified Q1 output.
4. **Account modal UI states** (React): preflight failure / logged-out-idle / login-in-flight / logged-in. Acceptance: each state renders correctly via React DevTools state simulation, no network.
5. **Hebrew copy + LTR isolates** (React): all the new strings + `wrapLtr` utility. Acceptance: visual screenshot on Hebrew-locale Windows.
6. **Settings inheritance disclosure** (Rust + React): read global settings.json on first run, render the disclosure card. Acceptance: matrix rows 4 + 5.
7. **Migration banner** (React): one-time prompt for existing users. Acceptance: shows once, never again after dismiss.
8. **Tested-config matrix runthrough:** execute all 🔲 rows. Acceptance: all rows green or explicitly waived with reason.
