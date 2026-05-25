# Secrets Vault — per-workspace API key / env-var management

Plan ID: `2026-05-24-secrets-vault`
Status: Drafted, awaiting approval. No code touched yet.
Origin: User request 2026-05-24 ("a place where a user can insert in the most secure way in the world, API keys, access tokens and similars… per workspace").

---

## 1. Goal

Let a Glyph user paste API keys, access tokens, and database URLs into Glyph once, and have them automatically available as environment variables to the `claude` child process when a session is spawned in the workspace that owns them — without those values landing in repos, transcripts, screen-shares, clipboards, or the Tauri parent process's own env table.

The user's framing was "most secure way in the world." That phrase doesn't have a real engineering answer on a desktop app (anything Glyph can decrypt, any same-user process can also decrypt). The honest framing — and the one this plan builds against — is **best practical**: OS-keychain at rest, encrypted blob, Rust-side redaction at the stream boundary, write-only-feeling UI, scoped injection, explicit warnings where the architecture cannot defend.

---

## 2. Non-goals (explicit, do not let them creep in)

- ❌ No cross-machine sync (OS keychain is per-user-per-machine; sync needs a portable wrapping key — a separate v2 plan with its own threat model).
- ❌ No master password unlock (rejected after the user picked "OS keychain only, zero friction").
- ❌ No file secrets, SSH keys, kubeconfigs, or structured records (env KEY=VALUE only in v1; file blobs are v1.5 if real demand surfaces).
- ❌ No defense against same-user malware running on the machine (any same-user process can read the same keychain Glyph reads — documented loudly in the UI, not "fixed" in code).
- ❌ No protection against secrets Anthropic's `claude` binary itself persists to `~/.claude/` (out of Glyph's reach — documented, with optional v1.1 scan tool).
- ❌ No hosted-secret-manager integration (1Password, Doppler, Infisical — separate product decision the user didn't ask for).

---

## 3. Threat model

What this vault defends against:
- 🛡️ Secrets being committed to git (no plaintext `.env` files in user workspaces).
- 🛡️ Secrets leaking into Glyph's own transcript files, the React component state, log output, or in-app dev tools.
- 🛡️ Secrets surfacing in screen-shares, screenshots, or the clipboard (write-only UI).
- 🛡️ A thief with a stolen laptop whose **OS lock-screen is engaged**. The OS keychain stays sealed until the OS user logs in.

What this vault explicitly does NOT defend against (must be documented at add-time in the UI per principle 12 — brutal honesty):
- 🔴 Same-user malware (any `npm postinstall`, VS Code extension, `pip install`, MCP server, or arbitrary tool the model spawns can read the same keychain entries Glyph reads, and can read the `claude` child's env block while it's alive).
- 🔴 An attacker with the laptop unlocked and the OS user logged in.
- 🔴 Anything `claude` itself writes to `~/.claude/` (its session/transcript files are written by Anthropic's binary, not Glyph — outside the redactor's reach).
- 🔴 Cross-machine attacker (sync isn't built; nothing to attack on a second machine).

---

## 4. Architecture (the chosen approach)

Five primitives, in dependency order:

### 4.1 `SecretsVault` trait + per-workspace JSON blob (Rust)

```rust
// src-tauri/src/secrets/mod.rs
pub trait SecretsVault {
    fn get_all(&self, scope: &VaultScope) -> Result<HashMap<String, String>, VaultError>;
    fn set(&self, scope: &VaultScope, key: &str, value: &str, flags: SecretFlags) -> Result<(), VaultError>;
    fn delete(&self, scope: &VaultScope, key: &str) -> Result<(), VaultError>;
    fn list(&self, scope: &VaultScope) -> Result<Vec<SecretMetadata>, VaultError>; // names + flags + last_used, never values
}

pub enum VaultScope {
    Global,
    Workspace(WorkspaceId), // newtype around Uuid
}

pub struct SecretFlags {
    pub is_production: bool,    // gates the prod-confirm prompt at injection
    pub low_entropy_acknowledged: bool, // user explicitly opted into a non-redactable value
}

pub struct SecretMetadata {
    pub key: String,
    pub flags: SecretFlags,
    pub last_validated_at: Option<u64>,
    pub last_validated_status: Option<ValidationStatus>, // Ok / Unauthorized / Unknown
    pub last_used_at: Option<u64>,
}
```

The default backing impl (`KeychainBlobVault`) stores one keychain entry per scope:
- **Global scope:** service `dev.glyph.secrets`, account `global`.
- **Workspace scope:** service `dev.glyph.secrets`, account `workspace.<uuid>`.
- Value is a JSON blob: `{ "version": 1, "secrets": { "OPENAI_API_KEY": { "value": "...", "flags": {...}, "metadata": {...} } } }`.

**Why blob over per-secret entries:** one read / one write / one delete per scope; no Windows wincred per-entry quota walls; the implementation lives behind a trait so v1.1 can switch to per-entry storage without changing any caller. The Expansionist's "profiles" argument is real but solved by trait swap, not by paying v1 complexity now.

**Size budget:** Windows wincred CRED_TYPE_GENERIC documents a 5120-byte (5 KB) limit per credential blob. A typical workspace with 5-10 env vars sits well under 1 KB. Vault `set()` returns `VaultError::BlobTooLarge` if blob would exceed 4 KB (headroom) and surfaces a clear error to the UI. v1.1 fallback: chunked blob if anyone hits it.

### 4.2 Workspace identity (UUID, NOT path)

New file: `app_local_data_dir/workspace_secrets_map.json`:
```json
{
  "version": 1,
  "workspaces": {
    "C:\\Projects\\my-app": "uuid-here",
    "C:\\Projects\\other": "different-uuid"
  }
}
```

- Lookup: canonicalize the workspace path (lowercase on Windows, resolve symlinks), look up the UUID. If absent, mint a new v4 UUID and persist.
- This map is the **only** place path → UUID lives. The keychain blob is keyed by UUID alone.
- On workspace-open, if no entry exists but a path-close-to-this exists, surface a "Did you move `<old>` → `<new>`? Rebind secrets?" UI flow.
- Path-keyed workspaces (history.json) keep using path. Secrets diverge intentionally — silent secret breakage on rename is much worse than dangling history. The plan acknowledges and accepts the divergence.

**Why not `.glyph/workspace.json` inside the workspace folder:** the council's recommendation, but introduces a dotfile into every user repo (visible to git, search, IDEs). Glyph's existing convention is "state lives in app-local-data" (history.json, glyph-settings.json, themes/*). Following that convention is more honest than inventing a new dotfile.

### 4.3 Spawn injection (mirror `inject.rs` exactly)

New: `src-tauri/src/secrets/inject.rs`. Signature mirrors `src-tauri/src/github/inject.rs`:

```rust
pub async fn inject_into_command(
    app: &AppHandle,
    cmd: &mut Command,
    workspace_id: &WorkspaceId,
) -> Result<InjectOutcome, String>
```

Behavior:
1. Read Global scope blob.
2. Read Workspace scope blob.
3. Merge: workspace values shadow global values (per the user's "Global defaults + per-workspace overrides" choice).
4. For any secret with `is_production: true`, emit an event `secrets:prod-key-injecting` so the frontend can show a confirm dialog *before the model sees the prompt*. (If user said no → return early with `Err`, session aborts cleanly).
5. Loop `cmd.env(key, &value)` for each merged pair.
6. Drop the local `HashMap` so the parent process doesn't linger on values past the function return (matches `inject.rs` discipline).
7. Append a names-only line to the audit log: `{ts, workspace_uuid, session_id, event: "inject", keys: [...]}`.
8. Return `InjectOutcome { keys_injected: Vec<String>, prod_keys: Vec<String> }` so `start_session` can emit a `secrets:injected` event for the session-header pill.

Called from `start_session` at [lib.rs:237](src-tauri/src/lib.rs#L237) at the same site as `github::inject::inject_into_command` (after cwd set, before spawn).

**Per-spawn, never ambient.** Mirror `inject.rs` discipline. Never `SetEnvironmentVariable`. Never `std::env::set_var`. Values exist only on the `Command` env block until `spawn()`, then exist only in the child's process.

### 4.4 Redactor at the stream-json boundary (Rust)

New: `src-tauri/src/secrets/redact.rs`.

Single entry point: `pub fn redact(input: &str, vault_view: &VaultView) -> Cow<'_, str>`. `VaultView` is a snapshot of injected key/value pairs for the active session — pre-computed at spawn and passed into the dispatch loop. The redactor compares against:

1. **Exact value match** for every injected value (fastest, catches the model echoing the key verbatim).
2. **Known high-entropy prefix patterns** regardless of length:
   - `sk-…`, `sk-ant-…` (OpenAI, Anthropic)
   - `ghp_…`, `ghs_…`, `gho_…`, `github_pat_…` (GitHub)
   - `xoxb-…`, `xoxp-…`, `xoxa-…` (Slack)
   - `AKIA[0-9A-Z]{16}`, `ASIA[0-9A-Z]{16}` (AWS)
   - `AIza[0-9A-Za-z_-]{35}` (Google API)
   - `glpat-…` (GitLab)
   - `sk_live_…`, `sk_test_…`, `rk_live_…`, `rk_test_…` (Stripe)
   - `nvapi-…` (NVIDIA)
3. **Generic high-entropy rule:** any base64-ish or hex-ish run of length ≥ 32 with Shannon entropy ≥ 4.0 bits/char.
4. **NOT substring matching** for short or low-entropy values. The Executor's `length ≥ 6` substring rule mangles transcripts (`claude`, `prompt`, `output`, `secret`). Two peer reviewers flagged it as "confidently broken." At add-time, the UI warns: "This value is short and won't be redacted from transcripts. Continue?" — the user's override lands in the audit log.

**Redaction choke-points (the single most important implementation detail):**
- Every stream-json frame in `dispatch.rs` before it's persisted to a transcript file *and* before it's forwarded to the frontend via Tauri event.
- Every log line written via `log::info!` / `log::warn!` etc. (custom log appender that wraps `env_logger` or `tracing_subscriber`).
- Every Tauri event payload that originates from `claude`-source data (`sdk:assistant`, `sdk:tool_use`, `sdk:tool_result`, `sdk:error`, etc.).

Replacement token: `[REDACTED:<key_name>]` so users can see which key leaked (e.g., `[REDACTED:OPENAI_API_KEY]`), useful for debugging without exposing the value.

### 4.5 Audit log (names only, append-only JSONL)

New: `app_local_data_dir/audit.log`.

Line shape:
```json
{"ts":1748185000000,"workspace_uuid":"...","session_id":"...","event":"inject","keys":["OPENAI_API_KEY","STRIPE_KEY"]}
{"ts":1748185001000,"workspace_uuid":"...","session_id":"...","event":"resume_inject","keys":["OPENAI_API_KEY"]}
{"ts":1748185100000,"workspace_uuid":"...","session_id":"...","event":"validate","key":"OPENAI_API_KEY","status":"ok"}
{"ts":1748186000000,"workspace_uuid":"...","session_id":"...","event":"override_low_entropy","key":"OPENAI_ORG"}
```

Never values. Never hashes (a hash of a known-format key like `sk-…` is reversible via prefix probing). Rotate at 10 MB → `audit.log.1` (gz). Settings → Secrets → Audit Log surface lets the user view + clear it.

---

## 5. Phases (vertical slices, each shippable)

Each phase ends in a working, tested state. No half-finished trunk.

### Phase A — Vault primitive + spawn injection (no UI)
The Monday-morning slice from the chairman's recommendation.
- `src-tauri/src/secrets/mod.rs` — trait + `KeychainBlobVault` impl.
- `src-tauri/src/secrets/workspace_id.rs` — UUID map (`workspace_secrets_map.json`) + canonicalization.
- `src-tauri/src/secrets/inject.rs` — `inject_into_command`, mirrors `github/inject.rs`.
- Wire into `start_session` at [lib.rs:237](src-tauri/src/lib.rs#L237) directly after the existing `github::inject::inject_into_command` site.
- Rust integration test: seed one entry via the trait, spawn a session, assert Claude `echo $env:MY_KEY` returns the value.
- **No UI yet.** Settings UI is Phase E.

Definition of done: a developer can manually edit a JSON file (or use a `cargo test` helper) to seed a secret, spawn a session, and prove the env var is available to the child. This is the irreversible architectural slice.

### Phase B — Redactor at stream-json boundary
- `src-tauri/src/secrets/redact.rs` — `redact()` + entropy + prefix regex set.
- Plumb a `VaultView` (snapshot of injected values for the session) through `dispatch.rs`'s stream loop.
- Add redaction calls at: (a) before `transcripts.rs` persists a frame, (b) before each `app.emit("sdk:*", …)` carrying claude-source data, (c) inside a custom log layer.
- Property test: feed every known prefix into a synthetic stream, assert it gets redacted; feed innocuous prose, assert nothing is touched.

### Phase C — Audit log
- `src-tauri/src/secrets/audit.rs` — append-only JSONL writer at `app_local_data_dir/audit.log`.
- Hook the `inject_into_command` and `redact_low_entropy_override` paths.
- Rotation at 10 MB.

### Phase D — Session resume + orphan GC
- Wire `secrets::inject_into_command` into the resume code path (NOT just initial spawn). Reviewer 1 caught this; non-negotiable.
- On Glyph startup, enumerate `dev.glyph.secrets` keychain entries (helper that lists by service name on each platform), reconcile against the workspace map, and either auto-delete or surface orphans in a Settings panel (default: surface, not auto-delete, so the user opts in).
- Test: delete a workspace folder, restart Glyph, verify orphan is detected.

### Phase E — Settings UI (global + per-workspace)
- New: `src/SecretsView.tsx` (component) + Settings → Secrets tab.
- **Global** sub-tab: list of global env vars, add/edit/delete, "this is a production key" toggle, "this value is short and won't be redacted" acknowledgment when low-entropy.
- **Per-workspace** sub-tab: same surface, scoped to the current workspace. Workspace values shadow globals; UI shows the shadow relationship inline ("Workspace value overrides global").
- Write-only-feeling rendering: show key name + last 4 chars only, never the full value. "Reveal" requires a confirm. Copy-to-clipboard is allowed (with auto-clear after 30s, matching 1Password convention) but each reveal is audit-logged.

### Phase F — Health-check pill + validators
- Session header pill: "Injected: `OPENAI_API_KEY`, `STRIPE_KEY`" with click-to-expand details.
- Per-key "Test" button in the Settings panel for the v1 validator allowlist:
  - **Anthropic:** `POST /v1/messages` with 1 token, `claude-haiku-4-5-20251001`. (Cheapest validation per principle 8.)
  - **OpenAI:** `GET /v1/models`. Free.
  - **Stripe:** `GET /v1/balance`. Free.
  - **AWS:** STS `GetCallerIdentity`. Free.
  - **GitHub:** existing `gh_cli::auth_status` path (already in repo).
- Everything else: no built-in test; "Last used" status only. Be honest in the UI.

### Phase G — `~/.claude/` scan tool (defer to v1.1)
- Settings → Secrets → "Scan Anthropic transcripts for known secret prefixes." On user click, walks `~/.claude/projects/**/*.jsonl`, surfaces files containing matches, lets the user purge.
- Deferred because: not strictly required for v1; touches a directory Glyph doesn't own; needs careful UX to avoid the user accidentally deleting their own session history.

---

## 6. Alternatives rejected (one paragraph each)

**Per-secret keychain entries (`glyph/{workspace_id}/{KEY}`).** The Expansionist's preferred shape and the long-term-correct one. Rejected for v1: more entries to manage, more keychain syscalls per spawn (slower cold start), and the "profiles" upside it unlocks is speculative for a v1 of a single-developer tool. Kept reversible behind the `SecretsVault` trait — when profiles ship in v2, swap the impl.

**Master password unlock.** Rejected when the user picked "OS keychain only, zero friction." A master password adds real defense-in-depth against the stolen-laptop case AND opens cross-machine sync as a v2, but it costs friction every Glyph launch. The v1.1 option remains: an opt-in toggle in Settings → Security ("Require master password to unlock secrets").

**`.glyph/workspace.json` dotfile inside the workspace folder.** The chairman's recommendation. Rejected for v1: introduces a dotfile into every user repo that needs gitignoring, can leak via tarballs/screenshots, and violates Glyph's existing convention ("state in app-local-data, not user folders"). The UUID lookup table in app_local_data achieves the same goal with no surface area in user repos.

**Substring redaction with length-≥-6 floor.** The Executor's recommendation. Rejected after peer review unanimously flagged it as transcript-mangling: redacts the literal words `claude`, `prompt`, `output`, `secret`, and any short identifier that collides with prose. Replaced by allowlist-only redaction with explicit warn-at-add-time for low-entropy values.

**Auto-inject everything by default into every session in a workspace.** Considered for UX simplicity. Rejected because production keys (`sk_live_…`, `AKIA…`) should not silently appear in any session that happens to be opened in that workspace — the user might be doing a quick read-only task. The production-flag confirm dialog at injection time forces explicit consent for prod values per session.

**Hosted secrets manager integration (1Password, Doppler, Infisical).** Out of scope per the user's framing. Separate product decision. Easy to layer on later as an alternative `SecretsVault` impl.

---

## 7. Security (per rule 13)

| Surface | Mitigation |
|---|---|
| At rest | OS keychain (Windows DPAPI / macOS Keychain / Linux Secret Service via `keyring` crate). Sealed to the OS user. |
| In transit (Glyph → child) | Per-spawn `cmd.env()` on `Command` object. No `SetEnvironmentVariable`. No `std::env::set_var`. Local binding dropped immediately. |
| In transit (model → renderer) | Redactor at stream-json boundary in Rust, before persistence and before Tauri event emission. Allowlist-only (prefixes + entropy). |
| Transcripts on disk (Glyph-owned) | Redacted before write. |
| Transcripts on disk (`~/.claude/`, claude-owned) | Out of Glyph's reach — documented in UI at add-time. v1.1 scan tool. |
| Clipboard | Write-only-feeling UI: reveal requires confirm, copy-to-clipboard auto-clears after 30s, each reveal is audit-logged. |
| Process tree (grandchildren inherit env) | Documented loudly at add-time: "Secrets you add here are visible to every command Claude runs, including npm/pip/cargo postinstall scripts. Add only what you trust this workspace's tooling with." Production-key flag adds per-session confirm. v2: per-tool scoping. |
| Same-user process visibility | Documented as out-of-scope: any same-user process (Process Explorer, Process Hacker, malicious npm package) can read the `claude` child's env block while alive. |
| Workspace folder deletion | Orphan GC at startup (Phase D). |
| Memory hygiene | Use the `zeroize` crate's `Zeroizing<String>` for the in-Rust secret-handling layer where reasonable. Note: this is best-effort on Windows; the OS may swap pages, dump cores, etc. Honest about the ceiling. |
| Crash dumps / WER | Deferred to v1.1. Setting WER policy on the child requires registry writes or `WerAddExcludedApplication` calls that need verification. Documented as a known v1 gap. |

Validation that needs to happen at boundaries:
- Secret key name must match `^[A-Z_][A-Z0-9_]*$` (POSIX env var rules, allows underscores).
- Secret value must be UTF-8, non-empty.
- Production-key heuristic auto-detects on add: matches against the prefix allowlist; user can override.

What we explicitly DO NOT log (logs are world-readable):
- Secret values.
- Hashes of secret values.
- Workspace UUIDs alone are OK (not secret); workspace UUID + key name list is the audit log shape.

---

## 8. Observability (per rule 14)

Every code path in the vault ships with namespaced logs from day one. Format: `[secrets <subsystem>] description { relevantValues }`. Values never logged; names, lengths, booleans, error variants only.

Subsystem namespaces:
- `[secrets vault]` — get/set/delete/list operations against the keychain.
- `[secrets inject]` — spawn-time injection at `start_session`.
- `[secrets resume-inject]` — resume-spawn-time re-injection.
- `[secrets redact]` — redaction matches and counts (never values).
- `[secrets audit]` — audit log appends.
- `[secrets gc]` — orphan reconciliation at startup.
- `[secrets ui]` — frontend `console.info` lines on add, delete, reveal, test, prod-confirm.

Example log lines (Rust side):
```
[secrets vault] get_all scope=workspace.{uuid} count=4 elapsed_ms=12
[secrets inject] injecting workspace={uuid} session={sid} keys=["OPENAI_API_KEY","STRIPE_KEY"] prod_keys=["STRIPE_KEY"]
[secrets redact] matched session={sid} key="OPENAI_API_KEY" pattern=exact_value len=51
[secrets redact] matched session={sid} pattern=prefix:sk-ant occurrences=2
[secrets audit] appended event=inject keys=2 file_size_bytes=12048
[secrets gc] orphan found uuid={uuid} no_workspace_match=true
```

Example log lines (TypeScript side, `src/SecretsView.tsx`):
```ts
console.info('[secrets ui] add clicked', { scope, keyName, isProduction });
console.info('[secrets ui] reveal confirm', { scope, keyName });
console.info('[secrets ui] test clicked', { scope, keyName, provider });
console.info('[secrets ui] prod-confirm shown', { sessionId, prodKeys });
```

Every UI action and every backend state transition has a log line. The bar (rule 14): a user reports "X doesn't work," they paste the console + Rust logs, the maintainer points at the exact step that failed.

---

## 9. Settings audit (per rule 15)

New section: **Settings → Secrets**. Tabs:
1. **Global** — list, add, edit, delete, reveal, test. Filter by key name.
2. **Per-workspace** — same surface, scoped to the current workspace.
3. **Audit log** — view (last 500 lines), download full, clear.
4. **Orphans** — review and bulk-delete orphaned keychain entries (default-on auto-detect).

New user-facing toggles (with defaults):
| Setting | Default | Rationale |
|---|---|---|
| Auto-delete orphaned secrets when a workspace is removed | ❌ off | Default to surface, not delete — destructive default is wrong when the user might just have moved a folder. |
| Auto-detect production keys by prefix (`sk_live_`, `AKIA`, `ghp_`) | ✅ on | Most users will accept the default; power users can opt out. |
| Confirm before injecting a production-flagged key | ✅ on | The defense-in-depth lever; users can disable per-key if they're tired of clicking. |
| Auto-clear clipboard after reveal | ✅ on, 30s | Matches 1Password convention. |
| Show redaction inline as `[REDACTED:KEY_NAME]` | ✅ on | Helps debugging; alternative is `[REDACTED]` opaque. |
| Run validators in background on startup | ❌ off | Background API calls cost money (Anthropic) or trip rate limits. Opt-in. |

Settings that are intentionally NOT exposed in v1, with reasons:
- Master password requirement: hidden until v1.1 (user explicitly picked "no master password").
- Cross-machine sync: not built.
- Per-tool-call scoping: v2.
- Hosted-manager integration: out of scope.
- Encryption algorithm selection: there is none to pick — DPAPI/Keychain/libsecret have one each.

---

## 10. UI/UX (per rules 10, 16)

The lazy user lens (rule 10): a user lands in Settings → Secrets, sees an empty state with one action: "Add your first key." They paste a value, pick scope (global / this workspace), and see it appear in a list with the key name + last 4 chars. They start a session in the workspace; a pill appears in the session header: "Injected: OPENAI_API_KEY." Done. Zero docs.

Visual design (rule 5 — no AI-generated tells, rule 16 — clean, intuitive, clear):
- Reuse Glyph's existing Settings component patterns (see [SettingsView.tsx](src/SettingsView.tsx)). Do not invent new visual language.
- Key list: one row per secret. Row: key name (mono), last-4 chars (`••••sk-AbCd`), tag chips for `production` and `low-entropy override`, last-validated timestamp + status dot (green/yellow/red), three-dot menu (edit, test, delete).
- Empty state: short, plain copy. "No secrets yet. Add one to make API keys and tokens available to Claude when you start a session in this workspace."
- Production-key confirm dialog: title "This session can see your production key." Body: "OPENAI_API_KEY (`sk_live_…AbCd`) is flagged as a production credential. Continue?" Buttons: "Cancel" (default focus), "Inject for this session."
- Low-entropy warning at add-time: shown in the modal as the user pastes a value < 12 chars or entropy < 4.0. "This value is short. Glyph won't be able to redact it from chat transcripts. Continue?"
- Reveal confirm: "Show the value of OPENAI_API_KEY?" Yes/cancel. Auto-rehide after 10s.
- Audit log surface: scrollable JSONL pretty-printed, search by key name and event type, "Clear log" with confirm.
- All copy: plain language, no jargon, no marketing voice, no em dashes, no "seamless," no "powerful." Just what the thing does.

Per rule 12 — what we will tell the user plainly, in the UI, not buried in docs:
- A small banner at the top of Settings → Secrets:
  > Secrets you add here are stored in your operating system's keychain and made available to Claude as environment variables when you start a session. They can be read by any program running as your user account, including npm/pip/cargo install scripts that Claude runs. Add only what you trust this workspace's tooling with.

This is brutal honesty (rule 12) as feature copy, not as a hidden warning.

---

## 11. Cost (per rule 8)

- **Keyring storage:** free (uses OS-provided credential stores).
- **Validators (Phase F):**
  - Anthropic test (`POST /v1/messages`, 1 token, haiku 4.5): ~$0.0000008 per test (1 input + 1 output token at $0.80/$4.00 per million). Free in practice.
  - OpenAI `GET /v1/models`: free.
  - Stripe `GET /v1/balance`: free.
  - AWS STS `GetCallerIdentity`: free.
  - GitHub `gh_cli::auth_status`: free.
- **Total recurring cost:** $0. Even with the Anthropic validator, you'd need to test 1M keys to spend a dollar.

No cost flag required.

---

## 12. Open questions / verification gaps

These are known unknowns the implementer should resolve during Phase A. Listed so they don't get glossed over.

1. **`keyring` crate pinning + version migration story.** Context7 confirmed `/websites/rs_keyring_keyring` (High reputation, 74 snippets) but Phase A should pin a specific version in `Cargo.toml` (likely `keyring = "3"`) and verify `Entry::new(service, account)?.set_password / get_password / delete_credential` works against wincred on Windows 11 specifically. Confirm async story (the crate is sync; we'll wrap in `tokio::task::spawn_blocking`).

2. **Windows wincred per-entry size limit.** Documented as 5120 bytes for `CRED_TYPE_GENERIC` in Wincred.h. Plan reserves 4 KB headroom with `BlobTooLarge` at 4 KB. **Verify with an actual write at 4096 bytes during Phase A**, not just relying on documentation.

3. **`zeroize` integration depth.** Use `Zeroizing<String>` for the in-process secret-handling layer, but accept that Tauri's IPC serializes through `serde_json::Value` which doesn't zero. Cleanest answer: secrets never round-trip through the renderer process; the renderer asks "list keys" and "set/delete by name + value pasted at the moment," and the backend handles values exclusively. The reveal flow is the one exception — for reveal, the value crosses IPC once and the renderer is responsible for not holding it (display, auto-hide, drop).

4. **Workspace UUID survivability across Glyph reinstall.** If the user uninstalls Glyph and reinstalls, `app_local_data/workspace_secrets_map.json` is gone but the keychain entries persist (keyed by UUID the user no longer has). Phase D's orphan GC handles this by surfacing orphans + offering to re-bind by user-confirmed path. The implementer should test this path explicitly.

5. **`claude --resume` re-injection.** Verify by reading the resume code path in `lib.rs` that it goes through the same `start_session` site as initial spawn. If there's a separate resume-spawn site, the inject call must be added there too. Reviewer 1's blind spot.

6. **Crash-dump mitigation (deferred).** Setting WER policy on the child via `WerAddExcludedApplication` requires registry writes per session — too invasive for v1. The realistic alternative is `SetErrorMode(SEM_NOGPFAULTERRORBOX)` on the child via `CreateProcess` `dwCreationFlags`, but `tokio::process::Command` doesn't expose this directly on Windows. v1.1 task: investigate Tauri's `command-child-process` extension points or drop down to raw `windows-rs` for the spawn.

---

## 13. Definition of done (overall v1)

A new user installs Glyph, opens Settings → Secrets, adds `OPENAI_API_KEY=sk-...` globally and `STRIPE_KEY=sk_test_...` per-workspace. They start a new session in that workspace. The session header shows "Injected: OPENAI_API_KEY, STRIPE_KEY." They type "Print my Stripe balance." Claude calls a Bash tool, runs `curl -u $STRIPE_KEY: https://api.stripe.com/v1/balance`, gets the response, summarizes. The user reads the transcript later — no key value appears anywhere in it (every echo is `[REDACTED:STRIPE_KEY]`). The user deletes the workspace; on next Glyph startup, an orphan-secrets banner offers to clean up the keychain entries. The user never sees a master password prompt, never edits a JSON file, never copy-pastes between Settings and a terminal.

If any of the above doesn't work end-to-end, v1 isn't done.
