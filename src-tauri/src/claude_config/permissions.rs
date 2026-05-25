// Typed view over the `permissions` slice of settings.json.
//
// Field set verified 2026-05-25 against
// https://json.schemastore.org/claude-code-settings.json:
//   • allow / deny / ask: arrays of rule strings (the schema's
//     `permissionRule` type is a free-form string — Claude's CLI
//     parses the rule grammar itself, we round-trip the strings
//     verbatim).
//   • defaultMode: enum string — values include "default",
//     "acceptEdits", "plan", "auto", "bypassPermissions",
//     "delegate", "dontAsk". We pass the string through untyped
//     because the enum may grow.
//   • disableBypassPermissionsMode / disableAutoMode: each accepts
//     the literal string "disable" or is omitted. Glyph round-trips
//     as Option<String>.
//   • additionalDirectories: array of absolute path strings claude
//     adds to its working set.
//
// What this module is NOT:
//   • A validator. Rule grammar is owned by the CLI; we don't try
//     to parse `Bash(npm test:*)` ourselves.
//   • A normalizer. If the user typed `Bash(  npm test  )` we save
//     `Bash(  npm test  )` verbatim. No silent edits.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PermissionsView {
    #[serde(default)]
    pub allow: Vec<String>,
    #[serde(default)]
    pub deny: Vec<String>,
    #[serde(default)]
    pub ask: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_bypass_permissions_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_auto_mode: Option<String>,
    #[serde(default)]
    pub additional_directories: Vec<String>,
}

impl PermissionsView {
    // True when every field is at its default — used to decide
    // whether to write `permissions: {}` or remove the key entirely.
    // Removing the key is the cleaner round-trip (matches a fresh
    // seeded file).
    pub fn is_empty(&self) -> bool {
        self.allow.is_empty()
            && self.deny.is_empty()
            && self.ask.is_empty()
            && self.default_mode.is_none()
            && self.disable_bypass_permissions_mode.is_none()
            && self.disable_auto_mode.is_none()
            && self.additional_directories.is_empty()
    }
}

// Extract the typed view from a full settings.json Value. Unknown
// nested fields inside `permissions` are NOT preserved by this
// extract/serialize round-trip — that's an intentional v1 limitation
// scoped to the permissions slice only (the outer settings.json is
// preserved fully, and Glyph IS aware of every permissions field the
// schema defines today). If the schema grows new keys under
// permissions, this struct will need to grow with it.
pub fn extract(doc: &Value) -> PermissionsView {
    let slice = match doc.get("permissions") {
        Some(v) => v,
        None => return PermissionsView::default(),
    };
    // Be lenient: serde_json::from_value rejects unknown fields
    // unconditionally only when deny_unknown_fields is set. We don't
    // set it (rationale above), so unknowns are dropped on the
    // extract path. Errors here mean a fundamentally wrong shape
    // (e.g. permissions is a string) — return default and let the
    // user re-save to normalize.
    serde_json::from_value(slice.clone()).unwrap_or_default()
}

// Inverse of `extract`: render a PermissionsView back into a Value
// suitable for `splice("permissions", ...)`. Returns `Value::Null`
// when the view is empty, so the splice removes the key entirely.
pub fn to_value(view: &PermissionsView) -> Value {
    if view.is_empty() {
        return Value::Null;
    }
    serde_json::to_value(view).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_returns_default_for_missing_key() {
        let doc: Value = serde_json::from_str("{}").unwrap();
        let view = extract(&doc);
        assert!(view.is_empty());
    }

    #[test]
    fn extract_round_trips_all_fields() {
        let doc: Value = serde_json::from_str(
            r#"{
                "permissions": {
                    "allow": ["Bash(npm run lint)", "WebFetch"],
                    "deny": ["Read(./.env)"],
                    "ask": ["Bash(curl *)"],
                    "defaultMode": "plan",
                    "disableBypassPermissionsMode": "disable",
                    "additionalDirectories": ["/foo", "/bar"]
                }
            }"#,
        )
        .unwrap();
        let view = extract(&doc);
        assert_eq!(view.allow, vec!["Bash(npm run lint)", "WebFetch"]);
        assert_eq!(view.deny, vec!["Read(./.env)"]);
        assert_eq!(view.ask, vec!["Bash(curl *)"]);
        assert_eq!(view.default_mode.as_deref(), Some("plan"));
        assert_eq!(view.disable_bypass_permissions_mode.as_deref(), Some("disable"));
        assert!(view.disable_auto_mode.is_none());
        assert_eq!(view.additional_directories, vec!["/foo", "/bar"]);
    }

    #[test]
    fn to_value_returns_null_for_empty() {
        let view = PermissionsView::default();
        assert!(to_value(&view).is_null());
    }

    #[test]
    fn to_value_omits_none_fields() {
        let view = PermissionsView {
            allow: vec!["WebFetch".into()],
            ..Default::default()
        };
        let v = to_value(&view);
        let obj = v.as_object().unwrap();
        assert!(obj.contains_key("allow"));
        assert!(!obj.contains_key("defaultMode"), "None should not serialize");
        assert!(!obj.contains_key("disableBypassPermissionsMode"));
    }

    #[test]
    fn round_trip_via_extract_then_to_value() {
        let doc: Value = serde_json::from_str(
            r#"{"permissions": {"allow": ["WebFetch"], "defaultMode": "auto"}}"#,
        )
        .unwrap();
        let view = extract(&doc);
        let back = to_value(&view);
        let obj = back.as_object().unwrap();
        assert_eq!(obj.get("allow").unwrap().as_array().unwrap().len(), 1);
        assert_eq!(obj.get("defaultMode").unwrap().as_str(), Some("auto"));
    }
}
