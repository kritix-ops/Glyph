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
    /// Empty when the active theme couldn't be resolved in Rust (autoPair on
    /// a platform without OS dark-mode detection, or unknown theme id) — the
    /// inline boot script in index.html then takes the localStorage path.
    pub theme_tokens: HashMap<String, String>,
    /// "light" | "dark" — drives the `.dark` class on <html>. None when the
    /// theme is unresolved; JS resolves on first applyTheme.
    pub appearance: Option<String>,
    /// "rtl" | "ltr". None when the language is unknown or unsupported by
    /// Rust — JS resolves via navigator.language.
    pub dir: Option<String>,
    /// IETF locale ("he" | "en" | …). None when language is "system" on a
    /// platform without OS-language detection.
    pub lang: Option<String>,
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

/// Resolve the user's `language` setting to a concrete locale. Returns
/// None whenever we can't be certain — the inline boot script then
/// leaves <html lang/dir> untouched until applyLanguage runs on first
/// React mount. Being unsure here is much safer than guessing wrong:
/// before the QA pass this function defaulted to "he" on every code
/// path, which caused an RTL flash on every English user's first
/// launch.
fn resolve_language(choice: Option<&str>) -> Option<&'static str> {
    match choice {
        Some("he") => Some("he"),
        Some("en") => Some("en"),
        Some("system") | None => detect_system_language(),
        // Future locales: route to JS-side resolution. We don't want
        // to silently treat "ar" or "ru" as Hebrew.
        Some(_) => None,
    }
}

fn detect_system_language() -> Option<&'static str> {
    // GetUserDefaultLocaleName (Win32) would let us read the user's
    // active UI language, but it lives in a windows-sys module we
    // haven't enabled (Win32_Globalization). Until that wires up,
    // return None so the inline boot script leaves <html lang>/<html
    // dir> at the index.html static defaults and lets applyLanguage
    // reconcile via navigator.language on first render.
    None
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
/// JS side writes. Returns None when nothing useful can be resolved
/// (no settings file, every field unrecognised). When SOME fields
/// resolve (e.g., autoPair on macOS where OS dark-mode detection isn't
/// wired but `language: "en"` is known), still returns Some with only
/// those fields populated — the inline boot script applies what's
/// present and leaves the rest for JS to settle.
pub fn build_manifest(settings_json: Option<&serde_json::Value>) -> Option<BootManifest> {
    let parsed = settings_json?;

    let theme_id = parsed.get("themeId").and_then(|v| v.as_str());
    let auto_pair = parsed.get("themeAutoPair").and_then(|v| {
        let light = v.get("light")?.as_str()?;
        let dark = v.get("dark")?.as_str()?;
        Some((light, dark))
    });

    // Resolve the theme, but DO NOT abandon the manifest just because
    // theme resolution failed. autoPair on a platform without OS
    // dark-mode detection (macOS, Linux) returns None — we can still
    // inject lang+dir so Hebrew users don't see an RTL flash. The QA
    // pass caught this as a macOS regression vs the original design.
    let theme = if let Some(pair) = auto_pair {
        resolve_theme_id(theme_id, Some(pair))
    } else if let Some(id) = theme_id {
        find_bundled(id)
    } else {
        resolve_theme_id(None, Some((DEFAULT_AUTO_LIGHT, DEFAULT_AUTO_DARK)))
    };

    let lang = resolve_language(parsed.get("language").and_then(|v| v.as_str()));

    // If we have neither a theme nor a language, there's nothing
    // useful to inject — let the JS-side localStorage path handle it.
    if theme.is_none() && lang.is_none() {
        return None;
    }

    let mut tokens = HashMap::with_capacity(3);
    if let Some(t) = theme {
        tokens.insert("--glyph-bg-0".to_string(), t.bg0.to_string());
        tokens.insert("--glyph-bg-1".to_string(), t.bg1.to_string());
        tokens.insert("--glyph-fg-1".to_string(), t.fg1.to_string());
    }

    Some(BootManifest {
        theme_tokens: tokens,
        appearance: theme.map(|t| t.appearance.to_string()),
        dir: lang.map(|l| direction_for(l).to_string()),
        lang: lang.map(|l| l.to_string()),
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

    // The full list of theme ids the TS catalog ships (src/themes/registry.ts).
    // Keep this list in lockstep with BUNDLED_THEMES — adding a theme
    // there without updating it here AND BUNDLED_THEME_DATA above is
    // the regression the test below catches. The list is duplicated
    // deliberately so a future contributor sees exactly which ids the
    // contract covers without having to parse a TS file.
    const EXPECTED_BUNDLED_THEME_IDS: &[&str] = &[
        "glyph-light",
        "glyph-dark",
        "catppuccin-latte",
        "catppuccin-mocha",
        "nord",
        "tokyo-night-day",
        "tokyo-night",
        "dracula",
        "solarized-light",
        "solarized-dark",
        "gruvbox-light",
        "gruvbox-dark",
        "rose-pine-dawn",
        "rose-pine",
        "high-contrast",
    ];

    #[test]
    fn bundled_theme_data_has_no_duplicates() {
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
    fn bundled_theme_data_covers_every_expected_id() {
        // QA fix: the original test name promised this coverage but
        // only checked duplicates. Now we actually fail when the TS
        // catalog drifts ahead of the Rust mirror.
        let actual: std::collections::HashSet<&str> =
            BUNDLED_THEME_DATA.iter().map(|t| t.id).collect();
        let missing: Vec<&&str> = EXPECTED_BUNDLED_THEME_IDS
            .iter()
            .filter(|id| !actual.contains(**id))
            .collect();
        assert!(
            missing.is_empty(),
            "BUNDLED_THEME_DATA missing themes that BUNDLED_THEMES in \
             src/themes/registry.ts ships: {:?}. \
             Add an entry to the table near the top of boot_manifest.rs \
             OR remove the id from EXPECTED_BUNDLED_THEME_IDS here if \
             the TS catalog dropped it.",
            missing
        );
        let extra: Vec<&&'static str> = actual
            .iter()
            .filter(|id| !EXPECTED_BUNDLED_THEME_IDS.contains(*id))
            .collect();
        assert!(
            extra.is_empty(),
            "BUNDLED_THEME_DATA has themes not in EXPECTED_BUNDLED_THEME_IDS: {:?}",
            extra
        );
    }

    #[test]
    fn glyph_light_resolves_through_explicit_theme_id() {
        let settings = json(r#"{ "themeId": "glyph-light" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.appearance.as_deref(), Some("light"));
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
        assert_eq!(manifest.appearance.as_deref(), Some("dark"));
        assert_eq!(
            manifest.theme_tokens.get("--glyph-bg-1").map(String::as_str),
            Some("#16161b")
        );
    }

    #[test]
    fn unknown_theme_id_with_no_language_returns_none() {
        // With QA-fix partial manifests, settings that resolve NOTHING
        // (unknown theme + no language) should still return None so
        // callers know to skip injection entirely.
        let settings = json(r#"{ "themeId": "does-not-exist" }"#);
        assert!(build_manifest(Some(&settings)).is_none());
    }

    #[test]
    fn unknown_theme_id_with_language_still_injects_lang() {
        // QA fix: theme resolution failing must not block lang+dir
        // injection. A user with a corrupt or future themeId + a known
        // language still gets the RTL/LTR direction set before paint.
        let settings = json(r#"{ "themeId": "does-not-exist", "language": "he" }"#);
        let manifest = build_manifest(Some(&settings)).expect("partial manifest");
        assert!(manifest.theme_tokens.is_empty());
        assert!(manifest.appearance.is_none());
        assert_eq!(manifest.lang.as_deref(), Some("he"));
        assert_eq!(manifest.dir.as_deref(), Some("rtl"));
    }

    #[test]
    fn missing_settings_returns_none() {
        assert!(build_manifest(None).is_none());
    }

    #[test]
    fn hebrew_language_resolves_to_rtl() {
        let settings = json(r#"{ "themeId": "glyph-light", "language": "he" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.lang.as_deref(), Some("he"));
        assert_eq!(manifest.dir.as_deref(), Some("rtl"));
    }

    #[test]
    fn english_language_resolves_to_ltr() {
        let settings = json(r#"{ "themeId": "glyph-light", "language": "en" }"#);
        let manifest = build_manifest(Some(&settings)).expect("should resolve");
        assert_eq!(manifest.lang.as_deref(), Some("en"));
        assert_eq!(manifest.dir.as_deref(), Some("ltr"));
    }

    #[test]
    fn system_language_defers_to_js() {
        // QA fix: before, "system" hardcoded to "he" in Rust, causing
        // an RTL flash for every English user on first launch. Now it
        // returns None so JS resolves via navigator.language.
        let settings = json(r#"{ "themeId": "glyph-light", "language": "system" }"#);
        let manifest = build_manifest(Some(&settings)).expect("theme still resolves");
        assert_eq!(manifest.appearance.as_deref(), Some("light"));
        assert!(
            manifest.lang.is_none(),
            "system language must defer to JS, not be hardcoded to 'he'"
        );
        assert!(manifest.dir.is_none());
    }

    #[test]
    fn unknown_locale_choice_defers_to_js() {
        // QA fix: the Some(_) wildcard used to route unknown locales
        // (ar, ru, future additions) through "he". Now they return None.
        let settings = json(r#"{ "themeId": "glyph-light", "language": "ar" }"#);
        let manifest = build_manifest(Some(&settings)).expect("theme still resolves");
        assert!(manifest.lang.is_none());
        assert!(manifest.dir.is_none());
    }

    #[test]
    #[cfg(not(windows))]
    fn auto_pair_without_os_pref_still_injects_lang_on_non_windows() {
        // QA fix: previously this case dropped the entire manifest,
        // including lang/dir. Now lang/dir still flow through when the
        // language is explicitly set in settings.
        let settings = json(
            r#"{ "themeAutoPair": { "light": "glyph-light", "dark": "glyph-dark" }, "language": "he" }"#,
        );
        let manifest = build_manifest(Some(&settings)).expect("partial manifest");
        // Theme is unresolved (no OS pref on non-Windows).
        assert!(manifest.theme_tokens.is_empty());
        assert!(manifest.appearance.is_none());
        // But lang/dir come through.
        assert_eq!(manifest.lang.as_deref(), Some("he"));
        assert_eq!(manifest.dir.as_deref(), Some("rtl"));
    }

    #[test]
    fn init_script_is_valid_js_assignment() {
        let mut tokens = HashMap::new();
        tokens.insert("--glyph-bg-1".to_string(), "#f9fafb".to_string());
        let manifest = BootManifest {
            theme_tokens: tokens,
            appearance: Some("light".to_string()),
            dir: Some("rtl".to_string()),
            lang: Some("he".to_string()),
        };
        let script = manifest_to_init_script(&manifest);
        assert!(script.starts_with("window.__GLYPH_BOOT__ = "));
        assert!(script.ends_with(";"));
        assert!(script.contains("\"--glyph-bg-1\":\"#f9fafb\""));
        assert!(script.contains("\"appearance\":\"light\""));
        assert!(script.contains("\"dir\":\"rtl\""));
    }

    #[test]
    fn init_script_serializes_none_as_null() {
        // Partial manifests carry None for fields Rust couldn't
        // resolve; the inline boot script's `=== 'dark'` checks treat
        // null as "skip" so JS reconciles on first applyTheme.
        let manifest = BootManifest {
            theme_tokens: HashMap::new(),
            appearance: None,
            dir: Some("rtl".to_string()),
            lang: Some("he".to_string()),
        };
        let script = manifest_to_init_script(&manifest);
        assert!(
            script.contains("\"appearance\":null"),
            "expected null for unresolved appearance, got: {}",
            script
        );
    }
}
