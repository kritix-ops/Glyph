// Fine-grained Personal Access Token storage.
//
// When a user binds a session to a repo with `tokenSource:
// "fine-grained-pat"`, the inject path reads the PAT from this
// module instead of from `gh auth token`. The PAT is one the user
// generated on github.com, scoped to exactly the one repo - so a
// prompt-injected README in the cloned repo can only abuse what
// THAT repo permits, never the user's full account.
//
// Storage: the `keyring` crate, which on Windows talks to wincred
// via DPAPI per-user encryption. We use a single service name
// ("glyph-github") and encode (host, account, remote_url) into the
// username so per-account / per-repo separation is automatic.
//
// Security shape (rule 13):
// - PATs never appear in logs. Length and a 4-char prefix at most.
// - The read function is `pub(crate)` so the frontend cannot
//   invoke it via Tauri - it lives behind inject.rs which sets
//   GH_TOKEN on a child process env and immediately drops the
//   local binding.
// - The frontend exposes set / delete / has, NOT read.
//
// _plans/2026-05-23-github-management.md Phase F.

use keyring::Entry;

use super::token_prefix;

/// Single hardcoded service name. Wincred groups all Glyph fgpats
/// under one Target Name prefix; per-repo separation lives in the
/// username field.
const SERVICE: &str = "glyph-github";

/// Compose the username string from the (host, account, remote_url)
/// triple. Format is `host:account:remote_url`. The triple is the
/// natural primary key - one user can have multiple accounts on
/// multiple hosts (github.com + GHES) and the same repo URL could
/// resolve to different repos across hosts.
fn compose_username(host: &str, account: &str, remote_url: &str) -> String {
    format!("{}:{}:{}", host, account, remote_url)
}

fn entry(host: &str, account: &str, remote_url: &str) -> Result<Entry, String> {
    let username = compose_username(host, account, remote_url);
    Entry::new(SERVICE, &username).map_err(|e| {
        log::warn!("[github fgpat] entry_err err={}", e);
        format!("keyring entry: {}", e)
    })
}

/// Store a fine-grained PAT. Overwrites any existing entry for the
/// same triple - the typical use case is "I rotated the token, here's
/// the new one." Returns the trimmed PAT's length for logging
/// purposes; the actual token is consumed by `set_password` and
/// never returned.
pub fn store_pat(
    host: &str,
    account: &str,
    remote_url: &str,
    pat: &str,
) -> Result<(), String> {
    let pat = pat.trim();
    if pat.is_empty() {
        return Err("token cannot be empty".to_string());
    }
    let e = entry(host, account, remote_url)?;
    e.set_password(pat).map_err(|err| {
        log::warn!(
            "[github fgpat] set_err host={} account={} repo={} err={}",
            host,
            account,
            remote_url,
            err
        );
        format!("keyring set: {}", err)
    })?;
    log::info!(
        "[github fgpat] stored host={} account={} repo={} token_len={} prefix={}",
        host,
        account,
        remote_url,
        pat.len(),
        token_prefix(pat)
    );
    Ok(())
}

/// Read the stored PAT for the triple. CRATE-PRIVATE: tokens must
/// not cross the IPC boundary. The only caller is `inject.rs` at
/// session-spawn time.
pub(crate) fn read_pat(
    host: &str,
    account: &str,
    remote_url: &str,
) -> Result<String, String> {
    let e = entry(host, account, remote_url)?;
    let pw = e.get_password().map_err(|err| {
        // Distinguish "no entry" from "broken keyring" so the user
        // gets the right error. keyring returns Error::NoEntry for
        // missing entries.
        let tag = if matches!(err, keyring::Error::NoEntry) {
            "not-found"
        } else {
            "read-failed"
        };
        log::warn!(
            "[github fgpat] read_err host={} account={} repo={} tag={}",
            host,
            account,
            remote_url,
            tag
        );
        format!("keyring read ({}): {}", tag, err)
    })?;
    log::info!(
        "[github fgpat] read host={} account={} repo={} token_len={} prefix={}",
        host,
        account,
        remote_url,
        pw.len(),
        token_prefix(&pw)
    );
    Ok(pw)
}

/// Remove a stored PAT. Idempotent: NoEntry is treated as success
/// (the caller asked for the entry gone; it is).
pub fn delete_pat(host: &str, account: &str, remote_url: &str) -> Result<(), String> {
    let e = entry(host, account, remote_url)?;
    match e.delete_credential() {
        Ok(()) => {
            log::info!(
                "[github fgpat] deleted host={} account={} repo={}",
                host,
                account,
                remote_url
            );
            Ok(())
        }
        Err(keyring::Error::NoEntry) => {
            log::info!(
                "[github fgpat] delete_nop host={} account={} repo={}",
                host,
                account,
                remote_url
            );
            Ok(())
        }
        Err(err) => {
            log::warn!(
                "[github fgpat] delete_err host={} account={} repo={} err={}",
                host,
                account,
                remote_url,
                err
            );
            Err(format!("keyring delete: {}", err))
        }
    }
}

/// Returns true iff a PAT is stored for the triple. The frontend
/// uses this to decide whether to render "PAT stored" pill on a row.
pub fn has_pat(host: &str, account: &str, remote_url: &str) -> Result<bool, String> {
    let e = entry(host, account, remote_url)?;
    match e.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(err) => {
            log::warn!(
                "[github fgpat] has_err host={} account={} repo={} err={}",
                host,
                account,
                remote_url,
                err
            );
            Err(format!("keyring has: {}", err))
        }
    }
}
