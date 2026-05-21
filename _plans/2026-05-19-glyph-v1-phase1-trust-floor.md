---
project: Glyph
date: 2026-05-19
status: approved (Yoav green-lit via "start with the plan" + OV cert decision)
parent: 2026-05-19-glyph-v1-power-user-roadmap.md
phase: 1 of v1.0 (Trust + Survival Floor)
duration: 2 weeks
authors: Yoav, Claude (Opus 4.7)
---

# Phase 1 — Trust + Survival Floor

## What ships

The license-to-operate for v1.0. Without this, no senior dev on the target persona (non-US dev / small consultancy running Claude Code against multiple client accounts on Windows) will paste their Anthropic API key into Glyph. Every later feature sits on this floor.

Six deliverables:

1. **Windows OV code-signing cert** — Yoav, external (1–3 weeks CA processing, parallel).
2. **Signed auto-updater** — Tauri updater plugin wired to GitHub Releases, signature verified against a public key bundled in the app.
3. **Crash capture** — frontend `window.onerror` / `unhandledrejection` + Rust panic hook → atomic write to a rotating log file in `app_local_data_dir`. Always on (it's just a local log).
4. **Crash report send** — opt-in flow that bundles the captured crash + redacted system info into a one-click "send to maintainer" or "open as GitHub issue" action. Off by default.
5. **Telemetry-with-consent** — opt-in only, default off, granular (separate toggles for crash send / anonymous usage / version-check ping). Settings UI explains exactly what each toggle sends.
6. **About / version / bug-report bundle screen** — surfacing app version, claude CLI version, OS info, log redactor (rule 13). One-click copy-to-clipboard for support.

## Scope guardrails

- No new dependencies beyond the Tauri updater plugin and `tauri-plugin-process` if needed. No Sentry, no DataDog, no Plausible in Phase 1. Crash send is plain HTTPS POST to a Glyph-owned endpoint (or GitHub-issue-draft URL — TBD W1) with the redacted bundle as body. Self-hosted, zero ongoing cost.
- No remote feature flags, no remote config. Trust floor is local-first.
- All consent UX in English + Hebrew from day one (existing i18n keys pattern).

## Acceptance criteria

- Fresh install opens with telemetry / crash-send / version-check OFF. Settings → Privacy & Updates clearly shows all three as OFF.
- Toggling any of the three writes to the existing settings JSON via the same `onPatch` path used by all other settings (rule 2).
- Crash hook fires on a forced panic in dev (e.g., a debug menu `crash now` action) and the next launch shows a one-time toast pointing the user at Settings → Privacy & Updates → "Review last crash."
- `cargo tauri build` produces an installer that the updater can recognize and update from on a test GitHub Release. After Yoav's OV cert arrives: signed installer + signed `.sig` published; updater verifies before applying.
- Bug-report bundle screen produces a markdown text block that's safe to paste publicly (no absolute paths under `C:\Users\<name>\`, no env values, no API-key-shaped strings). Manual eyeball before unredacted strings would land in it.

## Architecture

### Frontend

- New settings category `privacy` in `SettingsCategoryId`, inserted between `diagnostics` and `accounts` (the natural neighbor — both are app-level not preference-level; per rule 2 we match the existing ordering convention).
- New shape `PrivacySettingsShape` next to the existing shapes in `SettingsView.tsx`:
  ```ts
  export interface PrivacySettingsShape {
    autoUpdateCheck: boolean      // default: true (passive check; no install without consent)
    autoUpdateApply: 'never' | 'ask' | 'auto'  // default: 'ask'
    sendCrashReports: boolean     // default: false (opt-in)
    sendAnonymousUsage: boolean   // default: false (opt-in)
  }
  ```
- New section component `PrivacySection` following the existing `DiagnosticsSection` / `AppearanceSection` shape: SettingRow rows, namespaced `[glyph privacy]` console.info logs at every toggle.
- About / bug-bundle pane lives inside the existing `diagnostics` category (it already houses "Reset all", schema-version, paths). Adds three rows: app version, claude CLI version, "Copy bug report bundle" button with a preview modal.

### Backend (Rust)

- New module `src-tauri/src/trust/mod.rs` with submodules:
  - `mod updater` — wraps the Tauri updater plugin behind a thin command surface so the frontend doesn't import the plugin directly.
  - `mod crash` — sets a `std::panic::set_hook` that writes the panic message + backtrace (when available) atomically to `app_local_data_dir/crashes/<timestamp>.log`. Rotates: keeps last 10.
  - `mod redact` — pure function that takes a string blob, redacts paths, env values, key-shaped substrings, returns the cleaned blob. Unit-tested.
  - `mod telemetry` — read/write the consent flags, gated by the consent state for the (very limited) send paths. No-op when all flags are false.
- New tauri commands: `trust_check_for_update`, `trust_apply_update`, `trust_list_crashes`, `trust_send_crash_report`, `trust_bug_bundle`.
- Existing log infra (`tauri-plugin-log`) keeps logging at info level; the crash hook is additive.

### Wire-up to existing code

- `App.tsx` `DEFAULT_PRIVACY` constant added next to existing defaults; merged into `DEFAULT_SETTINGS` and the `GlyphSettings` shape.
- One new prop on `SettingsView`: `defaultPrivacy: PrivacySettingsShape`.
- Schema version in `_plans/2026-05-16-glyph-settings.md`-style migration bumps by 1 (additive, no destructive change).
- New i18n keys: `categories.privacy.label/hint`, `privacy.autoUpdate.*`, `privacy.crash.*`, `privacy.usage.*`, `privacy.bundle.*`. Both `he` and `en`.

## Security (rule 13)

- All consent flags default OFF except `autoUpdateCheck` (passive check that does not transmit identity; just a HEAD request to a public manifest). The active *apply* is `ask` by default — never silent.
- Crash reports never include the prompt or transcript. Crash bundle = panic message, backtrace, app version, OS string, claude CLI version. Nothing else.
- Redactor regex set is tested against a corpus of common shapes (absolute Windows paths, env-var assignments `KEY=value`, `sk-ant-*`-shaped strings, generic `[A-Za-z0-9-_]{32,}` API-key shapes). Tests live in `src-tauri/src/trust/redact.rs`.
- Updater signature: ed25519 public key bundled at build time. Private key is Yoav's, never in repo.
- No third-party telemetry SDK. Self-controlled or nothing.

## Observability (rule 14)

Namespaced tags this phase introduces:
- `[glyph privacy]` — settings toggles, consent state changes.
- `[trust updater]` — check-for-update, found-version, apply, error.
- `[trust crash]` — hook-fire, log-written, send-success, send-error.
- `[trust telemetry]` — flag-state, would-send (when disabled), did-send (when enabled).
- `[trust redact]` — input-size, output-size, rules-fired (counts only, never content).

Live console drawer (planned Phase 3) will surface these. For Phase 1 the existing console suffices.

## Settings audit (rule 15)

New category **Privacy & Updates**:
- Auto-update: check for updates (default ON, passive), apply behavior (ask / auto / never; default ask).
- Crash reports: send crash reports when they happen (default OFF, with a "what does this send?" explainer).
- Anonymous usage: send anonymous usage events (default OFF, separate from crash reports).
- Review last crash: opens the redacted last-crash log in a modal, regardless of consent (you can always see your own data).

Hardcoded choices that are intentionally NOT exposed: redactor regex set (security-load-bearing), update channel URL (single channel for v1.0; future-us can add "stable / beta" later).

## Risks

1. **OV cert timing.** Yoav ordered. 3–7 business days clean, 2–3 weeks worst case. Updater can ship unsigned for internal builds; first public release blocks on the cert.
2. **GitHub Releases as update host.** Free and zero-cost (rule 8). If GitHub rate-limits the manifest URL, we'd need a CDN fronting — defer until/unless it happens.
3. **The crash-send endpoint.** Choice between (a) GitHub issue draft URL (zero infra, public by default, redaction is mandatory), and (b) a tiny Cloudflare Worker (free tier, private, but Glyph operates an endpoint). W1 decision; default to (a) unless there's a reason to host.
4. **Solo + 2 weeks** for six deliverables is tight but doable because four of them (1, 3, 5, 6) are mostly UI + plumbing on top of existing settings infrastructure. Only the updater (2) and crash send (4) have real new surface area.

## Execution order

1. **Today**: write this spec (✓). Add `privacy` category scaffold to SettingsView (empty section, category tile only). Validates the wire-up before adding real settings.
2. **Day 2–3**: `PrivacySettingsShape` + `DEFAULT_PRIVACY` + section UI with the three opt-in toggles, no backend wiring yet. Pure UI ships first.
3. **Day 4–5**: Rust `trust/` module skeleton, panic hook, atomic crash log write, `trust_list_crashes` + "Review last crash" modal.
4. **Day 6–8**: Tauri updater plugin wiring, manifest format, dev-mode test against a fake GitHub Release. Unsigned for now.
5. **Day 9–10**: Redactor + tests, bug-report bundle screen in Diagnostics, copy-to-clipboard.
6. **Day 11–12**: Crash send path (GitHub issue draft route default; HTTPS post fallback), telemetry consent gates, end-to-end QA pass.
7. **Day 13–14**: Documentation update, release notes, internal dogfood release. Cert arrival (if not yet) gates the first public signed release.

## Operational steps for Yoav (can run in parallel with cert)

These unblock the updater fully. The Day 6–8 code is in but inert until step 1 lands.

### 1. Generate the updater signing keypair (one-time, ~2 minutes)

```sh
cargo tauri signer generate -w ~/.tauri/glyph.key
```

This produces two files:
- `~/.tauri/glyph.key` — **private** key. NEVER commit, NEVER share. Lives only on your machine until step 3.
- `~/.tauri/glyph.key.pub` — **public** key. Safe to commit.

### 2. Paste the public key into `tauri.conf.json`

Open `src-tauri/tauri.conf.json` and replace the empty `pubkey: ""` under `plugins.updater` with the contents of `~/.tauri/glyph.key.pub` as a single-line string.

### 3. (When you set up release CI) add the private key as a GitHub Actions secret

Two secrets needed for the release workflow:
- `TAURI_SIGNING_PRIVATE_KEY` — contents of `~/.tauri/glyph.key`.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — the passphrase you set when running `tauri signer generate` (empty string if you skipped it).

Until step 3, signed local builds work for testing but published releases won't be signed.

### 4. (Per release) the workflow must produce a `latest.json` and attach it as a release asset

Tauri's bundler auto-produces `<bundle>.msi.zip` + `<bundle>.msi.zip.sig` when `bundle.createUpdaterArtifacts: true` (already set). Your CI workflow takes the `.sig` file's contents and writes a `latest.json` like:

```json
{
  "version": "0.2.0",
  "notes": "First signed beta. Includes signed auto-update.",
  "pub_date": "2026-06-01T00:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<contents of the .msi.zip.sig file>",
      "url": "https://github.com/kritix-ops/Glyph/releases/download/v0.2.0/Glyph_0.2.0_x64_en-US.msi.zip"
    }
  }
}
```

Upload `latest.json` as a release asset on every release. The endpoint `https://github.com/kritix-ops/Glyph/releases/latest/download/latest.json` will then always resolve to it.

### 5. Until 1–2 land

The "Couldn't check for updates" path is visible in Settings → Privacy & updates. That's expected and intended — the frontend degrades gracefully so Glyph stays fully usable.

## QA checklist (Day 12 — manual pass before public v0.x ship)

Run through this list with a fresh build (`npm run tauri dev` after a clean `target/` and `dist/`). Each item is one acceptance criterion of Phase 1. Tick them as you go. If any fail, the trust floor isn't shippable.

### Settings → Privacy & updates

- [ ] Section appears in the category list, in both English and Hebrew.
- [ ] All four controls visible: Check for updates (toggle, ON by default), When an update is available (segmented: never / **ask** / auto), Send crash reports (OFF), Send anonymous usage (OFF).
- [ ] Toggling each control persists across an app restart.
- [ ] Reset button on each row goes back to the default.
- [ ] Hebrew layout reads RTL with the segmented control flowing correctly.

### Update flow

- [ ] **Check now** button → with `autoUpdateCheck` OFF, click still works manually.
- [ ] With a valid `latest.json` published at `kritix-ops/Glyph/releases/latest/download/latest.json` whose `version` is newer than `Cargo.toml`'s, the **Update banner** appears with version + release notes.
- [ ] With `autoUpdateApply` = ask, **Install now** button is visible; clicking it downloads, installs, restarts.
- [ ] With `autoUpdateApply` = never, a "Auto-install is disabled" hint shows; no install button.
- [ ] With `autoUpdateApply` = auto, install fires without a click.
- [ ] With no update available, the banner stays hidden.
- [ ] App-level **startup check** fires once at boot when `autoUpdateCheck` is ON (visible in dev console as `[trust updater] startup check …`). When OFF, the log says `startup check skipped (toggle off)` and no network call is made.

### Crash flow

- [ ] **Last crash** card shows "No crashes captured ✓" on a healthy install.
- [ ] Force a panic in dev (e.g., add `panic!("test")` to any command and trigger it). After the next launch, the card shows the panic with timestamp, size, filename.
- [ ] **Show details** button expands an inline `<pre>` with the full backtrace (LTR even when UI is Hebrew).
- [ ] **Report this crash** button opens the system browser with a pre-filled GitHub issue draft on `kritix-ops/Glyph` titled "Glyph crash report" with the redacted crash log embedded in the body.
- [ ] Verify the redacted body contains `<USER>` where your real username appeared in the path, and `sk-ant-<REDACTED>` if a key happened to be in the log.
- [ ] Crash log file remains on disk after report (we don't delete on send — the user owns the data).
- [ ] Rotation kicks in: with 11+ panics on disk, the oldest is removed.

### Bug bundle (Settings → Diagnostics)

- [ ] **Generate bundle** button produces a markdown body in the preview pane within 4 seconds.
- [ ] Body includes: Glyph version, OS + arch, Claude CLI version.
- [ ] **Copy to clipboard** copies the body; pasting elsewhere shows the same redacted markdown.
- [ ] **Open issue draft on GitHub** opens the system browser pre-filled at `kritix-ops/Glyph/issues/new`.
- [ ] **Regenerate** runs the build again (refreshes the body).
- [ ] When `claude` isn't on PATH, the bundle shows `Claude CLI: (unavailable: spawn: …)` and still generates cleanly.

### Redactor (Rust unit tests)

- [ ] `cargo test redact_tests --lib` from `src-tauri/` passes all 11 tests.
- [ ] Manual: paste `C:\Users\Yoav\Documents\foo`, `sk-ant-api03-xyz`, and `Bearer abc.def.ghi` into the bug-bundle body via console (or modify the format string temporarily) → verify all three are redacted after Regenerate.

### Observability

- [ ] Open the dev console and scroll the `[trust*]` / `[glyph privacy]` namespaces. Every toggle, every check, every apply, every crash list / read / report emits one line.
- [ ] On a panic, `[trust crash] log written to …` appears in stderr.
- [ ] Startup: `[trust crash] panic hook installed` + `[trust crash] canonical dir = …` both visible.

### Security posture

- [ ] `~/.tauri/glyph.key` (private key) is OUTSIDE the project tree.
- [ ] `tauri.conf.json` contains the public key string; no occurrences of "private" or the key file contents.
- [ ] `cargo tauri build` succeeds and produces `<bundle>.msi.zip` + `<bundle>.msi.zip.sig` under `src-tauri/target/release/bundle/nsis/` (or msi/). [Requires the OV cert for signed install; updater signing works independently.]
- [ ] Generate a fake `latest.json` referencing the local build, publish to a test GitHub Release, and verify the updater flow end-to-end.

### Anything you skip

Note skipped items below with why. A skipped item is not the same as a passed item.

## Known Phase 1 limitations (carried into Phase 2 backlog)

1. **Anonymous usage toggle is reserved infrastructure.** No telemetry feature is implemented yet; toggling it has no observable effect. When telemetry is built, the gate is already in place. Copy now reflects this honestly.
2. **Auto-prompt on new crash detection.** The `sendCrashReports` toggle is wired to controls future auto-prompting at launch (e.g., "We detected a crash — want to report it?"). For Phase 1 the user navigates to Settings → Privacy themselves; the **Report this crash** button is always present once they're there.
3. **Crash report subset of context.** The bundled crash log is panic + backtrace + system info only. No live console output is included yet — Phase 3 (live console drawer) will add a "include last N console lines" option.
4. **Update endpoint is GitHub Releases-only.** No CDN failover; if GitHub goes down, `Check now` errors gracefully. Add a CDN-fronted manifest URL alternative if availability becomes a real issue.

## Next plan

Phase 2 (W3–4): **Cost HUD + /resume reading Claude's native session files.** Separate plan to be written at end of W2.
