// Tauri command surface for the claude_config module.
//
// One async `#[tauri::command]` per UI-callable operation. Each
// validates the `account_id` via the existing path-traversal guard
// in `crate::account_dir_for` (lib.rs:4710-4731) — frontend-supplied
// IDs are treated as untrusted at the seam even though they
// originate from accounts.json that Glyph itself writes.
//
// All commands log under `[claude-config <op>]` so a failing flow
// can be diagnosed from logs alone (rule 14).

use std::path::PathBuf;

use serde_json::Value;
use tauri::AppHandle;

use super::api_key_helper;
use super::permissions::{self, PermissionsView};
use super::settings::{self, ClaudeConfigSnapshot};

// Resolve the per-account settings.json path, validating the
// account_id along the way. Centralizes the guard so every command
// gets it for free.
fn resolve_path(app: &AppHandle, account_id: &str) -> Result<PathBuf, String> {
    let dir = crate::account_dir_for(app, account_id)?;
    Ok(settings::settings_path_for(&dir))
}

#[tauri::command]
pub async fn glyph_claude_config_load(
    app: AppHandle,
    account_id: String,
) -> Result<ClaudeConfigSnapshot, String> {
    let path = resolve_path(&app, &account_id)?;
    log::info!(
        "[claude-config load] account={} path={}",
        account_id,
        path.display()
    );
    settings::load_snapshot(&path).map_err(Into::into)
}

#[tauri::command]
pub async fn glyph_claude_config_save_permissions(
    app: AppHandle,
    account_id: String,
    permissions: PermissionsView,
) -> Result<(), String> {
    let path = resolve_path(&app, &account_id)?;
    log::info!(
        "[claude-config save permissions] account={} allow={} deny={} ask={} defaultMode={:?}",
        account_id,
        permissions.allow.len(),
        permissions.deny.len(),
        permissions.ask.len(),
        permissions.default_mode,
    );
    let new_value = permissions::to_value(&permissions);
    settings::splice(&path, "permissions", new_value).map_err(Into::into)
}

// Save the apiKeyHelper path. Pass `path: None` (or an empty string)
// to clear the field — the splice with Value::Null removes the key
// from settings.json entirely.
#[tauri::command]
pub async fn glyph_claude_config_save_api_key_helper(
    app: AppHandle,
    account_id: String,
    path: Option<String>,
) -> Result<(), String> {
    let settings_path = resolve_path(&app, &account_id)?;
    let trimmed = path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    log::info!(
        "[claude-config save api_key_helper] account={} has_path={}",
        account_id,
        trimmed.is_some(),
    );
    let new_value = match trimmed {
        Some(s) => Value::String(s),
        None => Value::Null,
    };
    settings::splice(&settings_path, "apiKeyHelper", new_value).map_err(Into::into)
}

#[tauri::command]
pub async fn glyph_claude_config_run_api_key_helper(
    app: AppHandle,
    account_id: String,
) -> Result<api_key_helper::HelperRunResult, String> {
    let settings_path = resolve_path(&app, &account_id)?;
    let snap = settings::load_snapshot(&settings_path)?;
    let helper_path = snap.api_key_helper_path.ok_or_else(|| {
        "no apiKeyHelper configured for this account".to_string()
    })?;
    log::info!(
        "[claude-config run helper] account={} path={}",
        account_id,
        helper_path,
    );
    api_key_helper::run(&PathBuf::from(&helper_path))
        .await
        .map_err(Into::into)
}
