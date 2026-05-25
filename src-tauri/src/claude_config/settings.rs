// Schema-tolerant load / save of `accounts/<uuid>/settings.json`.
//
// The Claude Code settings.json schema (verified 2026-05-25 against
// https://json.schemastore.org/claude-code-settings.json) has 100+
// top-level keys. Glyph manages a small slice today (permissions,
// apiKeyHelper, hooks) and any others MUST round-trip untouched. A
// stripping save would silently delete the user's `env`, `model`,
// `statusLine`, `enabledPlugins`, `companyAnnouncements`, etc.
//
// Strategy:
//   • Load the file as `serde_json::Value` (preserves every byte).
//   • Extract typed views of the slices we manage.
//   • On save: re-read the file, splice the typed slice back in
//     (read-modify-write window), write atomically.
//
// The re-read at save time is intentional: two Glyph windows / tabs
// can edit different sections concurrently, and we want neither to
// clobber the other's unrelated change. Tight RMW windows are good
// enough for a single-user desktop app — we don't need OS-level locks.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ConfigError;

// Returns the path Glyph passes to claude as `--settings <path>` for
// the given account. Does NOT create the file or its parent dir —
// callers do that explicitly when writing.
pub fn settings_path_for(account_dir: &Path) -> PathBuf {
    account_dir.join("settings.json")
}

// Load the full settings.json as a Value. Missing file = empty object
// (not an error — many accounts are freshly seeded and have nothing
// custom in them yet). Parse errors propagate so we can surface them
// to the user instead of silently treating the file as empty (which
// would mask a corruption that a save would then overwrite).
pub fn load_raw(settings_path: &Path) -> Result<Value, ConfigError> {
    if !settings_path.exists() {
        return Ok(Value::Object(Default::default()));
    }
    let content = std::fs::read_to_string(settings_path)
        .map_err(|e| ConfigError::Io(format!("read settings.json: {}", e)))?;
    if content.trim().is_empty() {
        return Ok(Value::Object(Default::default()));
    }
    serde_json::from_str(&content)
        .map_err(|e| ConfigError::Parse(format!("parse settings.json: {}", e)))
}

// Atomic write: serialize to a sibling temp file then rename. Same
// pattern as `save_accounts` (lib.rs:4748). A crash mid-write either
// leaves the original file untouched or the new file fully written —
// never a half-written settings.json.
pub fn save_raw(settings_path: &Path, value: &Value) -> Result<(), ConfigError> {
    if let Some(parent) = settings_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| ConfigError::Io(format!("mkdir parent: {}", e)))?;
    }
    let pretty = serde_json::to_string_pretty(value)
        .map_err(|e| ConfigError::Parse(format!("serialize settings.json: {}", e)))?;
    let tmp = settings_path.with_extension("json.tmp");
    std::fs::write(&tmp, pretty.as_bytes())
        .map_err(|e| ConfigError::Io(format!("write temp settings.json: {}", e)))?;
    std::fs::rename(&tmp, settings_path)
        .map_err(|e| ConfigError::Io(format!("rename temp settings.json: {}", e)))?;
    Ok(())
}

// Splice a typed slice back into the on-disk settings.json. Reads
// the current file, replaces the named key, writes atomically. If
// `new_value` is `Value::Null`, the key is removed (this is how the
// caller asks "delete apiKeyHelper" or "clear hooks").
pub fn splice(settings_path: &Path, key: &str, new_value: Value) -> Result<(), ConfigError> {
    let mut doc = load_raw(settings_path)?;
    let obj = doc
        .as_object_mut()
        .ok_or_else(|| ConfigError::Parse("settings.json root is not an object".into()))?;
    if new_value.is_null() {
        obj.remove(key);
    } else {
        obj.insert(key.to_string(), new_value);
    }
    save_raw(settings_path, &doc)
}

// Top-level summary returned to the frontend on a single load call —
// avoids three round-trips to fetch permissions / apiKeyHelper / etc.
// PR 2 adds `hooks`. PR 3 stays on its own command surface (skills /
// agents live in different files).
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeConfigSnapshot {
    pub permissions: super::permissions::PermissionsView,
    pub api_key_helper_path: Option<String>,
    // Whether the file exists on disk. False = first reference, claude
    // treats the missing file as empty. The frontend uses this to show
    // a small "file will be created on first save" hint.
    pub file_exists: bool,
    // Absolute path on disk — surfaced so the user can copy it or open
    // it in their external editor.
    pub absolute_path: String,
}

// Read a snapshot of the slices PR 1 manages. Other settings.json
// keys are NOT returned — they round-trip untouched on save.
pub fn load_snapshot(settings_path: &Path) -> Result<ClaudeConfigSnapshot, ConfigError> {
    let doc = load_raw(settings_path)?;
    let permissions = super::permissions::extract(&doc);
    let api_key_helper_path = doc
        .get("apiKeyHelper")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    Ok(ClaudeConfigSnapshot {
        permissions,
        api_key_helper_path,
        file_exists: settings_path.exists(),
        absolute_path: settings_path.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    static COUNTER: AtomicU32 = AtomicU32::new(0);
    fn scratch() -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let pid = std::process::id();
        let p = std::env::temp_dir().join(format!("glyph-claude-config-test-{}-{}", pid, n));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn load_returns_empty_for_missing_file() {
        let dir = scratch();
        let path = dir.join("settings.json");
        let v = load_raw(&path).unwrap();
        assert!(v.as_object().unwrap().is_empty());
    }

    #[test]
    fn splice_preserves_unknown_fields() {
        let dir = scratch();
        let path = dir.join("settings.json");
        // Pre-existing file with a bunch of fields Glyph doesn't manage.
        std::fs::write(
            &path,
            r#"{"env":{"FOO":"bar"},"model":"claude-opus-4-7","statusLine":{"type":"command","command":"echo hi"},"apiKeyHelper":"/old/path"}"#,
        )
        .unwrap();
        // Splice in a new apiKeyHelper.
        splice(&path, "apiKeyHelper", Value::String("/new/path".into())).unwrap();
        // Reload and assert env / model / statusLine survived.
        let v = load_raw(&path).unwrap();
        let obj = v.as_object().unwrap();
        assert_eq!(obj.get("apiKeyHelper").unwrap(), &Value::String("/new/path".into()));
        assert!(obj.get("env").is_some(), "env survived: {:?}", obj.keys().collect::<Vec<_>>());
        assert_eq!(obj.get("model").unwrap(), &Value::String("claude-opus-4-7".into()));
        assert!(obj.get("statusLine").is_some());
    }

    #[test]
    fn splice_with_null_removes_key() {
        let dir = scratch();
        let path = dir.join("settings.json");
        std::fs::write(&path, r#"{"apiKeyHelper":"/path","env":{"X":"y"}}"#).unwrap();
        splice(&path, "apiKeyHelper", Value::Null).unwrap();
        let v = load_raw(&path).unwrap();
        let obj = v.as_object().unwrap();
        assert!(obj.get("apiKeyHelper").is_none());
        assert!(obj.get("env").is_some());
    }

    #[test]
    fn save_writes_pretty_json() {
        let dir = scratch();
        let path = dir.join("settings.json");
        let mut v = serde_json::Map::new();
        v.insert("apiKeyHelper".into(), Value::String("/p".into()));
        save_raw(&path, &Value::Object(v)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        // Pretty = multi-line with indentation.
        assert!(text.contains("\n"), "expected multi-line json, got: {}", text);
    }

    #[test]
    fn parse_error_propagates() {
        let dir = scratch();
        let path = dir.join("settings.json");
        std::fs::write(&path, "{not json").unwrap();
        let err = load_raw(&path).unwrap_err();
        match err {
            ConfigError::Parse(_) => {}
            other => panic!("expected Parse, got {:?}", other),
        }
    }
}
