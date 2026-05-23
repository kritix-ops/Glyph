// gh.exe binary locator.
//
// Implements the bundled-binary strategy from
// `_plans/2026-05-23-github-management.md`. The spike
// (`_plans/2026-05-23-github-spike-findings.md`) confirmed that `gh.exe`
// invoked from an arbitrary absolute path shares the system's Windows
// Credential Manager (wincred) state, so a user with `gh` already
// installed and signed in will see Glyph recognise their accounts
// immediately - no re-sign-in needed. Bundling our own copy guarantees
// the same behaviour for users who have never installed `gh`.
//
// Resolution order:
//   1. Bundled copy at `<resource_dir>/binaries/gh.exe` (preferred).
//   2. System install via `where gh.exe` / PATH lookup (fallback).
//   3. Error - surface the install path so the user can fix it.
//
// We resolve once at process startup and cache the result in a OnceLock.
// Per-call PATH lookups would open a small TOCTOU window where a
// shadowing `gh.exe` could be dropped onto PATH between calls.
//
// Bundling mechanics: tauri.conf.json's `bundle.resources` should list
// `binaries/gh.exe` so it gets copied into the installer's resource
// directory. The runtime lookup uses `AppHandle::path().resource_dir()`
// to find it. In dev (`npm run tauri dev`), the resource dir resolves
// to `src-tauri/`, so dropping `gh.exe` into `src-tauri/binaries/`
// works for both dev and production.

use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

/// Cached resolution. Populated on first call to `gh_path` and never
/// cleared. Holding `Result<PathBuf, String>` lets us cache the failure
/// path too - if we couldn't find gh at startup, subsequent UI actions
/// shouldn't re-run the lookup every click.
static GH_PATH_CACHE: OnceLock<Result<PathBuf, String>> = OnceLock::new();

/// Resource-dir-relative path to the bundled `gh.exe`. Lives under
/// `binaries/` to match Tauri's convention for sidecar-style binaries.
#[cfg(windows)]
const BUNDLED_REL_PATH: &str = "binaries/gh.exe";

#[cfg(not(windows))]
const BUNDLED_REL_PATH: &str = "binaries/gh";

/// Returns the path to the `gh` binary Glyph should invoke for all
/// subprocess calls. Resolves bundled-first, PATH-fallback, then errors
/// out with a user-readable message.
///
/// Idempotent: only does the actual lookup once per process. Subsequent
/// calls return the cached result (success or failure).
pub fn gh_path(app: &AppHandle) -> Result<PathBuf, String> {
    GH_PATH_CACHE
        .get_or_init(|| resolve_gh_path(app))
        .clone()
}

/// Internal resolution. Tries the bundled copy first, then PATH.
fn resolve_gh_path(app: &AppHandle) -> Result<PathBuf, String> {
    // Phase 1: bundled binary inside the app's resource dir. Production
    // builds get `binaries/gh.exe` copied here by Tauri's bundler when
    // `bundle.resources` is configured in tauri.conf.json. Dev builds
    // (npm run tauri dev) resolve resource_dir() to `src-tauri/`, so
    // dropping the file at `src-tauri/binaries/gh.exe` covers both.
    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join(BUNDLED_REL_PATH);
        if candidate.exists() {
            log::info!(
                "[github binary] resolved bundled path={}",
                candidate.display()
            );
            return Ok(candidate);
        }
        log::info!(
            "[github binary] bundled not present checked={}",
            candidate.display()
        );
    } else {
        log::warn!("[github binary] resource_dir() failed; skipping bundled check");
    }

    // Phase 2: PATH fallback. We deliberately use `which::which` semantics
    // (find first `gh` on PATH) instead of hardcoding `C:\Program Files\
    // GitHub CLI\gh.exe` because users may have installed via winget,
    // scoop, chocolatey, or a manual extract - all land in different
    // dirs. Re-implementing `which` inline keeps the dep graph small.
    if let Some(path) = which_gh_on_path() {
        log::info!("[github binary] resolved PATH path={}", path.display());
        return Ok(path);
    }

    log::warn!("[github binary] not found in bundle or PATH");
    Err(
        "GitHub CLI (gh) was not found. Glyph ships its own copy in production builds; \
         if you are running a dev build, install `gh` via winget or scoop, or copy \
         gh.exe into src-tauri/binaries/."
            .to_string(),
    )
}

/// Mini PATH search for `gh.exe` (Windows) / `gh` (everything else).
/// Walks `$env:PATH`, returns the first match. Returns `None` if no
/// directory on PATH contains a runnable candidate.
fn which_gh_on_path() -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    let exe_name = if cfg!(windows) { "gh.exe" } else { "gh" };

    for dir in std::env::split_paths(&path_env) {
        let candidate = dir.join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}
