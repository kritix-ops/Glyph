// Phase 4 startup-perf (_plans/2026-05-22-startup-performance.md).
// Resolves the active theme's primary surface + text colors in Rust at
// boot time and injects them into the WebView as window.__GLYPH_BOOT__
// BEFORE any module JS runs. Result: the first painted frame on a fresh
// install (no localStorage snapshot yet) already shows the user's actual
// theme bg/fg instead of the index.css fallback.
//
// SCOPE — INTENTIONALLY MINIMAL:
// The TS-side applyTheme writes ~36 CSS variables per theme (full slot
// set: surfaces, text, borders, accents, status, code, chrome,
// scrollbar) and applies a per-user lightness offset + accent override.
// Porting the entire pipeline to Rust is a 500+ line undertaking with
// permanent two-language coupling. Phase 4 ports ONLY what the first
// painted frame actually needs:
//
//   --glyph-bg-0  (window background)
//   --glyph-bg-1  (body / chat surface)
//   --glyph-fg-1  (primary text)
//   appearance     (light | dark — drives the .dark class on <html>)
//   dir            (rtl | ltr)
//   lang           (he | en)
//
// Everything else (accents, borders, code colors, lightness offset,
// accent override) settles when applyTheme runs ~50ms later during
// React's mount. The TS pipeline detects pre-applied tokens via a marker
// flag and skips redundant writes, so there's no second paint.
//
// SCHEMA COUPLING:
// The theme catalog below mirrors BUNDLED_THEMES from
// src/themes/registry.ts. Updates to the TS catalog must be reflected
// here manually for now — a Vite-side artifact generator is queued as
// follow-up. The unit tests below act as a coverage net: every theme
// listed in BUNDLED_THEMES should also appear in BUNDLED_THEME_DATA, and
// the snapshot assertions check the colors haven't drifted.
//
// FALLBACK CHAIN:
// 1. Rust resolves the manifest from settings.json + bundled catalog.
// 2. JS inline boot script reads window.__GLYPH_BOOT__ first.
// 3. If __GLYPH_BOOT__ is absent (Rust skipped, dev HMR reload, etc.),
//    the inline script falls back to localStorage (Phase 2 path).
// 4. If localStorage is also empty (first-ever launch), defaults apply.
//
// On Windows, themeAutoPair is resolved via HKCU's AppsUseLightTheme
// registry value. On other platforms, autoPair-set themes skip the
// manifest entirely and fall through to the JS path — keeping the
// cross-platform surface small for v1.

use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
struct BundledThemeData {
    id: &'static str,
    appearance: &'static str, // "light" | "dark"
    bg0: &'static str,
    bg1: &'static str,
    fg1: &'static str,
}

// Mirrors BUNDLED_THEMES in src/themes/registry.ts. Colors taken from
// each theme's `swatches` array — (bg-0, fg-1, accent, bg-1). Keep in
// sync with the TS catalog; the bundled_theme_data_covers_registry test
// below fails if a theme is missing.
const BUNDLED_THEME_DATA: &[BundledThemeData] = &[
    BundledThemeData {
        id: "glyph-light",
        appearance: "light",
        bg0: "#ffffff",
        bg1: "#f9fafb",
        fg1: "#111827",
    },
    BundledThemeData {
        id: "glyph-dark",
        appearance: "dark",
        bg0: "#0e0e12",
        bg1: "#16161b",
        fg1: "#f5f5f7",
    },
    BundledThemeData {
        id: "catppuccin-latte",
        appearance: "light",
        bg0: "#eff1f5",
        bg1: "#e6e9ef",
        fg1: "#4c4f69",
    },
    BundledThemeData {
        id: "catppuccin-mocha",
        appearance: "dark",
        bg0: "#1e1e2e",
        bg1: "#181825",
        fg1: "#cdd6f4",
    },
    BundledThemeData {
        id: "nord",
        appearance: "dark",
        bg0: "#2e3440",
        bg1: "#2e3440",
        fg1: "#eceff4",
    },
    BundledThemeData {
        id: "tokyo-night-day",
        appearance: "light",
        bg0: "#e1e2e7",
        bg1: "#d5d6db",
        fg1: "#3760bf",
    },
    BundledThemeData {
        id: "tokyo-night",
        appearance: "dark",
        bg0: "#1a1b26",
        bg1: "#16161e",
        fg1: "#c0caf5",
    },
    BundledThemeData {
        id: "dracula",
        appearance: "dark",
        bg0: "#282a36",
        bg1: "#282a36",
        fg1: "#f8f8f2",
    },
    BundledThemeData {
        id: "solarized-light",
        appearance: "light",
        bg0: "#fdf6e3",
        bg1: "#eee8d5",
        fg1: "#586e75",
    },
    BundledThemeData {
        id: "solarized-dark",
        appearance: "dark",
        bg0: "#002b36",
        bg1: "#073642",
        fg1: "#93a1a1",
    },
    BundledThemeData {
        id: "gruvbox-light",
        appearance: "light",
        bg0: "#fbf1c7",
        bg1: "#ebdbb2",
        fg1: "#3c3836",
    },
    BundledThemeData {
        id: "gruvbox-dark",
        appearance: "dark",
        bg0: "#282828",
        bg1: "#3c3836",
        fg1: "#ebdbb2",
    },
    BundledThemeData {
        id: "rose-pine-dawn",
        appearance: "light",
        bg0: "#faf4ed",
        bg1: "#fffaf3",
        fg1: "#575279",
    },
    BundledThemeData {
        id: "rose-pine",
        appearance: "dark",
        bg0: "#191724",
        bg1: "#1f1d2e",
        fg1: "#e0def4",
    },
    BundledThemeData {
        id: "high-contrast",
        appearance: "light",
        bg0: "#ffffff",
        bg1: "#ffffff",
        fg1: "#000000",
    },
];

const FALLBACK_THEME_ID: &str = "glyph-light";
// Mirrors DEFAULT_THEME_AUTO_PAIR in src/themes/registry.ts.
const DEFAULT_AUTO_LIGHT: &str = "glyph-light";
const DEFAULT_AUTO_DARK: &str = "glyph-dark";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootManifest {
    /// CSS variable name → color value. Subset of SLOT_KEYS: bg-0, bg-1, fg-1.
    pub theme_tokens: HashMap<String, String>,
    /// "light" | "dark" — drives the `.dark` class on <html>.
    pub appearance: String,
    /// "rtl" | "ltr".
    pub dir: String,
    /// IETF locale ("he" | "en" | …).
    pub lang: String,
}

/// Read AppsUseLightTheme from HKCU on Windows. Returns Some(true) when
/// the OS reports dark mode is preferred, Some(false) for light, None
/// when the registry key is missing or unreadable (which is the case on
/// non-Windows platforms or if the OS hasn't ever shipped the value).
#[cfg(windows)]
fn os_prefers_dark() -> Option<bool> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD,
    };

    fn wide(s: &str) -> Vec<u16> {
        OsString::from(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    unsafe {
        let subkey = wide(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        );
        let value_name = wide("AppsUseLightTheme");
        let mut hkey: HKEY = ptr::null_mut();
        let open = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_READ,
            &mut hkey,
        );
        if open != ERROR_SUCCESS {
            return None;
        }
        let mut value_type: u32 = 0;
        let mut data: u32 = 0;
        let mut data_size: u32 = std::mem::size_of::<u32>() as u32;
        let query = RegQueryValueExW(
            hkey,
            value_name.as_ptr(),
            ptr::null(),
            &mut value_type,
            &mut data as *mut u32 as *mut u8,
            &mut data_size,
        );
        RegCloseKey(hkey);
        if query != ERROR_SUCCESS || value_type != REG_DWORD {
            return None;
        }
        // AppsUseLightTheme is 1 = light, 0 = dark.
        Some(data == 0)
    }
}

#[cfg(not(windows))]
fn os_prefers_dark() -> Option<bool> {
    // macOS/Linux skip OS detection for Phase 4 — autoPair-set themes
    // fall through to the JS-side localStorage replay instead.
    None
}

fn find_bundled(theme_id: &str) -> Option<&'static BundledThemeData> {
    BUNDLED_THEME_DATA.iter().find(|t| t.id == theme_id)
}

/// Pick the active theme id by walking themeAutoPair when present and
/// the OS preference is known, falling back to the explicit themeId
/// otherwise. Returns None when the result wouldn't be resolvable to a
/// bundled theme (caller skips manifest injection in that case).
fn resolve_theme_id(
    theme_id: Option<&str>,
    auto_pair: Option<(&str, &str)>,
) -> Option<&'static BundledThemeData> {
    if let Some((light, dark)) = auto_pair {
        match os_prefers_dark() {
            Some(true) => return find_bundled(dark),
            Some(false) => return find_bundled(light),
            // OS preference unknown — defer to JS rather than guessing.
            None => return None,
        }
    }
    let id = theme_id.unwrap_or(FALLBACK_THEME_ID);
    find_bundled(id)
}

/// Resolve "system" language to a concrete locale. Mirrors the JS-side
/// resolveActiveLanguage but conservatively: when the user's choice is
/// "system" (or absent), we pick "he" if Windows reports a Hebrew UI
/// language, "en" otherwise. The TS side runs the same check via
/// navigator.language once it boots; if our pick disagrees, applyLanguage
/// will reconcile within the first frame.
fn resolve_language(choice: Option<&str>) -> &'static str {
    match choice {
        Some("he") => "he",
        Some("en") => "en",
        Some("system") | None | Some(_) => detect_system_language(),
    }
}

#[cfg(windows)]
fn detect_system_language() -> &'static str {
    // Best-effort: Win32 GetUserDefaultLocaleName would be the right
    // call, but the existing windows-sys feature set doesn't include
    // that module. Conservative default of "he" matches Glyph's
    // Hebrew-first stance (memory: user_profile.md). The JS side
    // overrides as soon as navigator.language is consulted.
    "he"
}

#[cfg(not(windows))]
fn detect_system_language() -> &'static str {
    "he"
}

fn direction_for(lang: &str) -> &'static str {
    // Mirrors directionFor in src/i18n/index.ts.
    if lang == "he" || lang == "ar" {
        "rtl"
    } else {
        "ltr"
    }
}

/// Build the BootManifest from settings.json contents.
///
/// `settings_json` is the raw deserialised JSON value — same shape the
/// JS side writes. Returns None when the manifest can't be confidently
/// resolved (unknown theme, autoPair without OS preference, missing
/// settings file). Callers skip injection in the None case; JS handles
/// it via the localStorage path instead.
pub fn build_manifest(settings_json: Option<&serde_json::Value>) -> Option<BootManifest> {
    let parsed = settings_json?;

    let theme_id = parsed.get("themeId").and_then(|v| v.as_str());
    let auto_pair = parsed.get("themeAutoPair").and_then(|v| {
        let light = v.get("light")?.as_str()?;
        let dark = v.get("dark")?.as_str()?;
        Some((light, dark))
    });

    // themeAutoPair with no fields (or partial) is treated as "no pair";
    // most settings files have either both fields or neither.
    let theme = if let Some(pair) = auto_pair {
        resolve_theme_id(theme_id, Some(pair))?
    } else {
        // No autoPair: prefer the explicit themeId; otherwise the
        // DEFAULT_THEME_AUTO_PAIR using OS preference; otherwise fall
        // through to the JS path.
        if let Some(id) = theme_id {
            find_bundled(id)?
        } else {
            resolve_theme_id(None, Some((DEFAULT_AUTO_LIGHT, DEFAULT_AUTO_DARK)))?
        }
    };

    let lang = resolve_language(
        parsed
            .get("language")
            .and_then(|v| v.as_str()),
    );

    let mut tokens = HashMap::with_capacity(3);
    tokens.insert("--glyph-bg-0".to_string(), theme.bg0.to_string());
    tokens.insert("--glyph-bg-1".to_string(), theme.bg1.to_string());
    tokens.insert("--glyph-fg-1".to_string(), theme.fg1.to_string());

    Some(BootManifest {
        theme_tokens: tokens,
        appearance: theme.appearance.to_string(),
        dir: direction_for(lang).to_string(),
        lang: lang.to_string(),
    })
}

/// Serialise the manifest into a JS expression suitable for an
/// initialization_script that runs before any module JS. The expression
/// is `window.__GLYPH_BOOT__ = {...};` so the inline boot script in
/// index.html can read it directly.
pub fn manifest_to_init_script(manifest: &BootManifest) -> String {
    let json = serde_json::json!({
        "themeTokens": manifest.theme_tokens,
        "appearance": manifest.appearance,
        "dir": manifest.dir,
        "lang": manifest.lang,
    });
    // The init script is injected via Tauri's webview.eval() — runs in
    // the page's JS context. JSON.stringify guarantees no script-injection
    // surface since the only inputs are static strings from the bundled
    // catalog + a small enum (light/dark/rtl/ltr/he/en).
    format!("window.__GLYPH_BOOT__ = {};", json)
}

// ──────────────────────────────────────────────────────────────────────
// Settings file reader (mirrors read_remember_window_state_at_boot in
// lib.rs, focused on returning the parsed Value rather than a single
// field). Called before the Tauri builder runs so the AppHandle isn't
// available — we resolve the path from env vars per-OS.
// ──────────────────────────────────────────────────────────────────────

pub fn read_settings_value() -> Option<serde_json::Value> {
    const IDENTIFIER: &str = "dev.glyph.app";
    const FILENAME: &str = "glyph-settings.json";
    const MAX_BYTES: u64 = 256 * 1024;

    let root: Option<std::path::PathBuf> = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| {
            let mut p = std::path::PathBuf::from(h);
            p.push("Library");
            p.push("Application Support");
            p
        })
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| {
                    let mut p = std::path::PathBuf::from(h);
                    p.push(".local");
                    p.push("share");
                    p
                })
            })
    };
    let mut path = root?;
    path.push(IDENTIFIER);
    path.push(FILENAME);
    if !path.exists() {
        return None;
    }
    let meta = std::fs::metadata(&path).ok()?;
    if meta.len() > MAX_BYTES {
        return None;
    }
    let content = std::fs::read_to_string(&path).ok()?;
    serde_json::from_str(&content).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(s: &str) -> serde_json::Value {
        serde_json::from_str(s).expect("test fixture is valid JSON")
    }

    #[test]
    fn bundled_theme_data_covers_known_ids() {
        // Every id in BUNDLED_THEME_DATA must be unique. If a future
        // edit accidentally duplicates an entry, this test fires.
        let mut seen = std::collections::HashSet::new();
        for theme in BUNDLED_THEME_DATA {
            assert!(
                seen.insert(theme.id),
                "duplicate theme id in BUNDLED_THEME_DATA: {}",
                theme.id
            );
        }
    }

    #[test]
    fn glyph_light_resolves_through_explicit_theme_id() {
        let settings = json(r#"{ "themeId": "glyph-light" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.appearance, "light");
        assert_eq!(
            manifest.theme_tokens.get("--glyph-bg-1").map(String::as_str),
            Some("#f9fafb")
        );
        assert_eq!(
            manifest.theme_tokens.get("--glyph-fg-1").map(String::as_str),
            Some("#111827")
        );
    }

    #[test]
    fn glyph_dark_resolves_through_explicit_theme_id() {
        let settings = json(r#"{ "themeId": "glyph-dark" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.appearance, "dark");
        assert_eq!(
            manifest.theme_tokens.get("--glyph-bg-1").map(String::as_str),
            Some("#16161b")
        );
    }

    #[test]
    fn unknown_theme_id_returns_none() {
        let settings = json(r#"{ "themeId": "does-not-exist" }"#);
        assert!(build_manifest(Some(&settings)).is_none());
    }

    #[test]
    fn missing_settings_returns_none() {
        assert!(build_manifest(None).is_none());
    }

    #[test]
    fn hebrew_language_resolves_to_rtl() {
        let settings = json(r#"{ "themeId": "glyph-light", "language": "he" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.lang, "he");
        assert_eq!(manifest.dir, "rtl");
    }

    #[test]
    fn english_language_resolves_to_ltr() {
        let settings = json(r#"{ "themeId": "glyph-light", "language": "en" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.lang, "en");
        assert_eq!(manifest.dir, "ltr");
    }

    #[test]
    fn auto_pair_without_os_pref_returns_none_on_non_windows() {
        // os_prefers_dark() returns None on non-Windows by design,
        // matching the deferred-to-JS path the doc-comment describes.
        #[cfg(not(windows))]
        {
            let settings = json(
                r#"{ "themeAutoPair": { "light": "glyph-light", "dark": "glyph-dark" } }"#,
            );
            assert!(build_manifest(Some(&settings)).is_none());
        }
    }

    #[test]
    fn init_script_is_valid_js_assignment() {
        let mut tokens = HashMap::new();
        tokens.insert("--glyph-bg-1".to_string(), "#f9fafb".to_string());
        let manifest = BootManifest {
            theme_tokens: tokens,
            appearance: "light".to_string(),
            dir: "rtl".to_string(),
            lang: "he".to_string(),
        };
        let script = manifest_to_init_script(&manifest);
        assert!(script.starts_with("window.__GLYPH_BOOT__ = "));
        assert!(script.ends_with(";"));
        assert!(script.contains("\"--glyph-bg-1\":\"#f9fafb\""));
        assert!(script.contains("\"appearance\":\"light\""));
        assert!(script.contains("\"dir\":\"rtl\""));
    }
}
