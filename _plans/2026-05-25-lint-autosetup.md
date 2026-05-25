# 2026-05-25 — Lint Auto-Setup (auto-detect + offer install)

## Origin

Triggering observation: a Glyph session against
`kritix-ops/totowc26` did a TSX edit, then the post-edit React review
tool tried to lint and reported:

> "ESLint deps aren't installed locally — skipping tool validation. The
>  code itself is straightforward."

Yoav saw this and asked for a "crucial, robust" fix. The validation
silently fell through, which is the worst failure mode — the user
believes the change was reviewed when it wasn't. Every Glyph user
project that ships without ESLint is going to hit this.

## Goals

1. When Glyph opens (or first interacts with) a user project that has
   no ESLint installed, the user is offered a one-click setup so the
   review tools that Claude runs as part of edits **stop skipping**.
2. The setup is project-local, not Glyph-global — ESLint lives in the
   user's project, same as it would if they had run `npm i -D eslint`
   by hand. Glyph never ships its own bundled ESLint that fights
   framework conventions (Next.js, Vite, Tauri all have opinions).
3. The user can permanently dismiss the prompt per project, and
   globally turn the feature off in Settings.
4. The flow respects the lazy-user bar (rule #10): one click to set
   up, one click to dismiss, never blocks the chat, never re-prompts
   the same project after a decision.

## Constraints

- Cross-platform: Windows + macOS + Linux. We can't assume `npm` is on
  PATH; we have to probe.
- The user's project may already have a partial ESLint setup (legacy
  `.eslintrc`, or `eslint` in deps but no config) — we have to detect
  the partial state and not duplicate.
- We do **not** touch the user's `package.json` without explicit
  consent (showing them the exact command we'll run, before running).
- The install runs as a child process in the user's project dir; never
  elevated, never inheriting Glyph's own cwd.
- Next.js, Vite/React, Tauri+React, plain Node/TS each want different
  presets. Picking the wrong preset is worse than picking none — false
  positives train users to ignore the validator.
- Plays nicely with the project's existing package manager
  (npm / pnpm / yarn / bun) — pick the one that owns the lockfile.

## Requirements

- **Trigger:** when a session is bound to a `cwd` (the workspace path
  that already flows through `claude_runtime_send` / `register_session_meta`
  in lib.rs). One detection per cwd per app launch — cached.
- **Detection signal "no ESLint":**
  - No `eslint.config.{js,mjs,cjs,ts}` and no `.eslintrc*` at the cwd.
  - AND no `"eslint"` in `package.json` devDependencies/dependencies.
  - AND a `package.json` exists (otherwise it's not a JS project; skip
    silently).
- **Framework probe** (best-effort, never blocks):
  - `next` in deps → Next.js preset (`eslint-config-next`).
  - `vite` in devDeps + `react` in deps → Vite + React preset (mirror
    of Glyph's own `eslint.config.js`).
  - `react` in deps without Vite → plain React + TS preset.
  - Neither → TS-only preset.
- **Package manager probe:** lockfile-driven —
  `pnpm-lock.yaml` → pnpm; `yarn.lock` → yarn; `bun.lockb` → bun;
  `package-lock.json` or none → npm.
- **Prompt:** non-modal banner inside the active session, NOT a popup
  that steals focus. Text: "ESLint isn't set up in this project. Add
  it so code reviews don't get skipped?" Two buttons: **Set up** and
  **Not for this project**. Tiny `×` to dismiss this session only.
- **Set up flow:**
  - Show the exact command + the exact config file we're about to
    write, in a confirm step. Lazy-user reads it in 2 seconds, no
    surprise installs.
  - Run install via `Command::new` in the project cwd, stream stdout
    to a status pill.
  - On success: write `eslint.config.js` (flat config), add
    `"lint": "eslint ."` to scripts if missing.
  - On failure: surface the exact stderr so the user can act on it.
- **Per-project suppression:** stored in a JSON file under
  `$APPLOCALDATA/glyph/lint-autosetup-suppressed.json`, a list of
  cwds the user has opted out of.

## UI/UX (rule #16)

- **Banner location:** top of the chat surface, below the topbar,
  above the messages. Same vertical slot as the `RateLimitBanner` —
  one banner at a time wins; the lint banner has lower priority.
- **Visual:** uses the existing `--glyph-accent` for the "Set up"
  button; muted neutral for "Not for this project". No icons that
  scream AI-generated (no gradient lightbulbs).
- **States:**
  - idle (offering) → "Add ESLint?" + 2 buttons
  - confirming → expanded panel showing command + config preview
  - running → progress text "Installing eslint, typescript-eslint…"
  - success → green check + "ESLint is set up. The next edit will
    be validated." auto-dismisses after 4s.
  - failed → red banner with collapsible stderr + "Try again" button.
- **Mobile/narrow window:** banner stacks the buttons; same affordances.
- **RTL:** banner uses per-line `detectDir` on user-visible strings
  (memory: feedback_rtl_per_line + feedback_detectdir_hebrew_bias).
- **Keyboard:** Tab focuses Set-up first, Esc dismisses for session.

## Settings (rule #15)

New section in `SettingsView.tsx` → **Code review tooling**:

- Toggle: **Auto-detect missing ESLint and offer setup** (default ON).
  Key: `linting.autoSetupEnabled`.
- Sub-toggle (only enabled when above is ON): **Show suggested config
  preview before installing** (default ON). Key:
  `linting.previewConfigBeforeInstall`. Off = quieter flow, just shows
  the command.
- Button: **Manage suppressed projects** → opens a small list of cwds
  the user dismissed permanently, with a "remove" affordance to bring
  the prompt back.
- Diagnostics row: count of detections so far + last detection's cwd.

Default is ON because the cost of the prompt is one click; the cost
of silently-skipped review is broken code merging.

## Security (rule #13)

- Project cwd comes from the existing session meta (already
  user-trusted, already validated by `register_session_meta`). We
  reject empty / relative paths.
- The npm / pnpm / yarn / bun binary is resolved via `which` on the
  system PATH; we do **not** download a binary, do **not** invoke a
  shell with concatenated strings. `Command::new(pm).args([...])`,
  with every argument a literal, never user-interpolated.
- We **show** the exact command before running it. The user is
  authorising the specific install.
- We refuse to write `eslint.config.js` if a non-empty one exists.
- We refuse to install if the project has `package.json` with
  unfamiliar package-manager markers (e.g. `"packageManager": "...@..."`
  pinning a different PM than the one we'd pick) — we surface the
  conflict instead of silently switching.
- Suppressed-projects file is JSON, written via the same trusted
  appLocalData path conventions already used for attachments
  (memory: feedback_attachment_architecture).
- We log to a namespaced channel only; we never log file contents,
  never log env vars, never log auth tokens.

## Observability (rule #14)

Front end console:
```
[lint detect] scanning cwd={cwd} reason=session-bound
[lint detect] result hasConfig={bool} hasDep={bool} pkgManager={pnpm|npm|yarn|bun} framework={next|vite-react|react|ts}
[lint prompt] showing banner cwd={cwd}
[lint prompt] user choice action={setup|dismissProject|dismissSession} cwd={cwd}
[lint install] starting cmd={cmd} args={args} cwd={cwd}
[lint install] exit code={n} durationMs={n}
[lint config] wrote eslint.config.js cwd={cwd} preset={preset}
[lint config] skipped writeConfig reason={existsNonEmpty|userDeclined}
```

Rust backend (`log::info!` with `[glyph lint]` prefix):
```
[glyph lint] detect cwd={} hasConfig={} hasDep={} pm={} fw={}
[glyph lint] install spawn pm={} cwd={}
[glyph lint] install done code={:?} stdoutLen={} stderrLen={}
[glyph lint] write_config cwd={} preset={}
```

## Approach chosen — Option 3 (auto-detect + offer install)

Rationale (echoing the chat conversation, captured here so future
sessions don't relitigate):
- Project-local install is the only way to play well with the framework
  the user's project actually uses. A Glyph-bundled lint runtime
  fights every project's eslint-config-next / vite presets and
  produces false positives that train the user to ignore the validator
  — worse than no validator at all.
- Auto-installing silently violates least-surprise: the user wakes up
  with a modified package.json and a new lockfile diff. Prompting
  once, with the exact command on screen, gives the lazy-user value
  (one click) without violating consent.
- Per-project suppression + global Settings toggle means a user who
  has opinions about lint tooling is never nagged twice.

## Alternatives rejected

- **Option 1 — one-shot fix in `kritix-ops/totowc26`.** Solves the
  one project, doesn't generalise; the next project Yoav opens will
  hit the same skip. Rejected because the original ask was "crucial
  feature", not "one-time hotfix".
- **Option 2 — Glyph-bundled lint runtime.** Glyph ships an ESLint
  binary and a default flat config; invokes it for any project that
  lacks one. Rejected because:
  - Next.js, Vite, Tauri each have established eslint presets we'd
    have to reimplement or wrap.
  - A bundled runtime is invisible — the user can't `npm run lint` to
    get the same result the validator got, so the tool's output is
    unverifiable from outside Glyph.
  - Versioning hell: when ESLint 11 ships, Glyph's bundled copy goes
    stale, and a Glyph release becomes a security/lint update path
    for every user project. Not a place we want to be.
- **Silent auto-install.** Lowest friction, highest betrayal. We've
  all seen IDEs that "helpfully" add a package and break a checked-in
  lockfile. Hard no.

## Test plan

Manual QA (per rule #6):
- Golden path: open kritix-ops/totowc26 → banner appears → click
  "Set up" → confirm panel → install runs → success state → run a
  trivial edit → review tool actually runs (no skip message).
- Edge: project with `eslint.config.js` already → banner does not
  show.
- Edge: project with `.eslintrc.json` (legacy) → banner does not
  show; detection treats legacy config as present.
- Edge: project with `"eslint"` in devDeps but no config file →
  banner offers "write config only" path (no install).
- Edge: project with `pnpm-lock.yaml` → install command uses `pnpm`.
- Edge: project with `packageManager: "yarn@..."` pin → conflict
  surfaced, no silent switch.
- Edge: install fails (network, npm not on PATH) → red banner +
  stderr visible, retry button works.
- Edge: user clicks "Not for this project" → next session in same
  cwd does not re-prompt; entry shows up in Settings list; removing
  it from Settings list brings prompt back next session.
- Edge: Settings toggle OFF → banner never shows in any project.
- Edge: cwd is empty / no package.json → silent skip, no banner.
- Edge: RTL: Hebrew strings render right-aligned; mixed Hebrew/Latin
  preserves per-line direction (memory rules).
- Edge: 360px width → buttons stack, all text readable.
- Regression: RateLimitBanner still wins priority when both could show.
- Regression: existing eslint-using projects (Glyph itself!) show no
  banner.

Automated:
- Rust unit test: `detect_lint_state(cwd)` against fixture project
  dirs (one of each: no-config-no-dep, config-yes, dep-yes-config-no,
  legacy-eslintrc, no-package-json).
- Rust unit test: `pick_package_manager(cwd)` against fixture
  lockfiles.
- React: a small render test that the banner respects suppression
  state.

## Open questions

1. Do we want a **review preset chooser** in v1 (next/vite/plain) or
   v2? Leaning v1 — one extra dropdown in the confirm panel, costs
   nothing, lets a contrarian user pick a stricter config.
2. Should the success state mention that we added a `lint` npm
   script? Yes — call it out so the user knows `npm run lint` works.
3. Should we offer to add a pre-commit hook (husky / lint-staged)?
   No — out of scope. Different consent surface, different failure
   mode. v2 candidate.
4. When the post-edit review tool inside Claude is itself a skill
   that runs outside Glyph's control — does this plan actually unblock
   it? Working assumption: yes, because the skill probes for ESLint
   the same way `npm run lint` would, and once it's installed the
   skill stops skipping. To confirm during golden-path QA.

## Out of scope

- Configuring Prettier, Stylelint, husky, lint-staged, or any other
  tool. v1 is ESLint only — that's what was actually skipped.
- Migrating legacy `.eslintrc` to flat config. Detection treats
  legacy as "configured" and leaves it alone.
- CI integration (GitHub Actions, etc.). The user's CI is their
  business.
- Monorepo handling (root + packages). Detect at the cwd Glyph was
  given; v2 can recurse.
