// Lint auto-setup: detects projects with no ESLint installed and gives
// the renderer enough metadata to offer a one-click install. See
// _plans/2026-05-25-lint-autosetup.md.
//
// Why a dedicated module: the GitHub subsystem (`src-tauri/src/github`)
// established the pattern of keeping a coherent feature behind a single
// module wall — detection, child-process exec, and the suppression
// store all belong together here. lib.rs only wires the commands.
//
// Security stance (rule #13): every child process invocation uses
// `Command::new` with literal args (no string concatenation, no shell
// interpolation). The cwd is validated to be absolute and to actually
// exist before any spawn. We never download a binary; we look the
// package manager up via PATH. We refuse to write `eslint.config.js`
// over an existing non-empty file.
//
// Observability (rule #14): every public command emits a namespaced
// `[glyph lint]` log on entry, decision branches, and exit. The
// frontend pairs these with its own `[lint *]` console logs so a
// silent failure leaves a trail on both sides.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::process::Command;

// 5 minutes. `npm install` against a cold cache on a slow connection
// can comfortably take 90s; 5min gives margin without letting a wedged
// child hang the renderer indefinitely.
const INSTALL_TIMEOUT_SECS: u64 = 5 * 60;

// Filename the suppression store lives in, under app_local_data_dir.
// Same neighborhood as glyph-settings.json so backups pick it up.
const SUPPRESS_STORE_FILE: &str = "lint-autosetup-suppressed.json";

// Frontend-facing snapshot of what we found at `cwd`. Camel-case to
// match the rest of the IPC surface (rest of lib.rs uses default
// serde naming, but the React side already consumes camelCase from
// the GitHub commands — see github::commands for the precedent).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LintState {
    /// True when the dir contains `package.json`. False = not a JS
    /// project; the frontend skips the banner entirely.
    pub has_package_json: bool,
    /// True when `eslint.config.{js,mjs,cjs,ts}` OR any `.eslintrc*`
    /// exists at the project root.
    pub has_config: bool,
    /// True when `eslint` appears in dependencies or devDependencies.
    pub has_dep: bool,
    /// Best-effort framework guess driven by package.json deps. Drives
    /// the default preset offered to the user.
    pub framework: String,
    /// Lockfile-driven package manager pick: "pnpm" | "yarn" | "bun"
    /// | "npm". Defaults to "npm" when no lockfile is found.
    pub package_manager: String,
    /// True when this cwd is in the per-project suppression store.
    pub suppressed: bool,
    /// Conflict signal: the project pins a packageManager (Corepack)
    /// other than what we'd pick from the lockfile. When set, the
    /// frontend surfaces the conflict instead of silently switching.
    pub package_manager_conflict: Option<String>,
}

// One install preset: what we'd install + what we'd write. The
// frontend renders these in a dropdown so a user with an opinion can
// pick something other than the framework-probed default.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LintPreset {
    /// Stable id: "next" | "vite-react" | "react" | "ts" | "js".
    pub id: String,
    /// Human-readable label used in the dropdown.
    pub label: String,
    /// Packages to install via the chosen package manager. Strings
    /// are passed verbatim as args — never interpolated into a shell.
    pub packages: Vec<String>,
    /// Full file content the writer will drop into `eslint.config.js`.
    pub config_content: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u128,
    pub timed_out: bool,
    /// The full command line we ran, reconstructed for the UI's
    /// success/failure card. Args are space-joined as a display
    /// string only — never re-executed.
    pub command: String,
}

// Argument shape for the "write config + maybe patch package.json"
// command. Kept here so the lib.rs invoke_handler line is one symbol.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteConfigArgs {
    pub cwd: String,
    pub config_content: String,
    /// When true and the project's package.json lacks a `lint`
    /// script, we add `"lint": "eslint ."` to scripts. We never
    /// overwrite an existing script with that name.
    pub add_lint_script: bool,
}

// ───────────────────────── detection ─────────────────────────

#[tauri::command]
pub async fn glyph_lint_detect(
    app: AppHandle,
    cwd: String,
) -> Result<LintState, String> {
    let path = validate_cwd(&cwd)?;
    log::info!("[glyph lint] detect cwd={}", path.display());

    let has_package_json = path.join("package.json").is_file();
    let has_config = scan_for_eslint_config(&path);
    let (has_dep, pkg_manager_pin) = scan_package_json(&path);
    let lockfile_pm = pick_package_manager_from_lockfile(&path);
    let pm = lockfile_pm.clone().unwrap_or_else(|| "npm".to_string());
    let conflict = match (&pkg_manager_pin, &lockfile_pm) {
        (Some(pin), Some(lock)) if pin != lock => Some(pin.clone()),
        // Pin without a lockfile is fine — use the pin.
        _ => None,
    };
    let framework = detect_framework(&path);
    let suppressed = is_suppressed(&app, &path).unwrap_or(false);

    let state = LintState {
        has_package_json,
        has_config,
        has_dep,
        framework,
        package_manager: conflict.clone().unwrap_or(pm),
        suppressed,
        package_manager_conflict: conflict,
    };
    log::info!(
        "[glyph lint] detect result hasPkgJson={} hasConfig={} hasDep={} fw={} pm={} suppressed={} conflict={:?}",
        state.has_package_json,
        state.has_config,
        state.has_dep,
        state.framework,
        state.package_manager,
        state.suppressed,
        state.package_manager_conflict,
    );
    Ok(state)
}

// Return all presets ranked best-first for the framework probed at
// `cwd`. The frontend renders the first one as the default selection.
#[tauri::command]
pub async fn glyph_lint_presets(cwd: String) -> Result<Vec<LintPreset>, String> {
    let path = validate_cwd(&cwd)?;
    let fw = detect_framework(&path);
    log::info!("[glyph lint] presets fw={}", fw);
    Ok(presets_ranked_for(&fw))
}

// ───────────────────────── install ─────────────────────────

#[tauri::command]
pub async fn glyph_lint_install(
    cwd: String,
    package_manager: String,
    packages: Vec<String>,
) -> Result<InstallResult, String> {
    let path = validate_cwd(&cwd)?;
    if packages.is_empty() {
        return Err("No packages to install.".to_string());
    }
    // Defense in depth: every package arg must look like an npm
    // identifier. Refuse anything that could be re-interpreted by a
    // shell even though we never use one.
    for p in &packages {
        if !looks_like_npm_pkg(p) {
            return Err(format!("Refusing suspicious package name: {}", p));
        }
    }
    let pm = normalize_package_manager(&package_manager)?;
    let args = install_args_for(&pm, &packages);
    let display = format!("{} {}", pm, args.join(" "));
    log::info!(
        "[glyph lint] install spawn pm={} cwd={} args={:?}",
        pm,
        path.display(),
        args
    );

    let mut cmd = Command::new(&pm);
    cmd.current_dir(&path);
    for a in &args {
        cmd.arg(a);
    }
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let started = Instant::now();
    let timeout = Duration::from_secs(INSTALL_TIMEOUT_SECS);
    let outcome = tokio::time::timeout(timeout, cmd.output()).await;
    let elapsed = started.elapsed().as_millis();

    match outcome {
        Ok(Ok(out)) => {
            let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
            let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
            let code = out.status.code().unwrap_or(-1);
            log::info!(
                "[glyph lint] install done code={} duration_ms={} stdoutLen={} stderrLen={}",
                code,
                elapsed,
                stdout.len(),
                stderr.len()
            );
            Ok(InstallResult {
                exit_code: code,
                stdout,
                stderr,
                duration_ms: elapsed,
                timed_out: false,
                command: display,
            })
        }
        Ok(Err(e)) => {
            log::warn!("[glyph lint] install spawn error: {}", e);
            Err(format!(
                "Couldn't run `{}` — is it on PATH? ({})",
                pm, e
            ))
        }
        Err(_) => {
            log::warn!("[glyph lint] install timed out after {}s", INSTALL_TIMEOUT_SECS);
            Ok(InstallResult {
                exit_code: -1,
                stdout: String::new(),
                stderr: format!(
                    "Timed out after {} seconds.",
                    INSTALL_TIMEOUT_SECS
                ),
                duration_ms: elapsed,
                timed_out: true,
                command: display,
            })
        }
    }
}

// ───────────────────────── config write ─────────────────────────

#[tauri::command]
pub async fn glyph_lint_write_config(args: WriteConfigArgs) -> Result<(), String> {
    let path = validate_cwd(&args.cwd)?;
    let config_path = path.join("eslint.config.js");
    if config_path.exists() {
        // Empty file is fine to overwrite (some tooling drops a stub);
        // anything else and we bail — the user might have hand-tuned
        // a config we shouldn't clobber.
        let existing = std::fs::read_to_string(&config_path).unwrap_or_default();
        if !existing.trim().is_empty() {
            log::info!(
                "[glyph lint] write_config skipped cwd={} reason=existsNonEmpty",
                path.display()
            );
            return Err(
                "eslint.config.js already exists. Refusing to overwrite — open and edit it manually if you want a new shape.".to_string(),
            );
        }
    }
    std::fs::write(&config_path, &args.config_content)
        .map_err(|e| format!("Couldn't write eslint.config.js: {}", e))?;
    log::info!(
        "[glyph lint] write_config wrote cwd={} bytes={}",
        path.display(),
        args.config_content.len()
    );

    if args.add_lint_script {
        if let Err(e) = patch_package_json_lint_script(&path) {
            // Soft fail — config write already happened.
            log::warn!("[glyph lint] add lint script failed: {}", e);
        }
    }
    Ok(())
}

// ───────────────────────── suppression store ─────────────────────────

#[tauri::command]
pub async fn glyph_lint_list_suppressed(app: AppHandle) -> Result<Vec<String>, String> {
    let store = read_suppression_store(&app)?;
    let mut out: Vec<String> = store.into_iter().collect();
    out.sort();
    Ok(out)
}

#[tauri::command]
pub async fn glyph_lint_suppress(app: AppHandle, cwd: String) -> Result<(), String> {
    let path = validate_cwd(&cwd)?;
    let key = path_key(&path);
    let mut store = read_suppression_store(&app)?;
    let inserted = store.insert(key.clone());
    if inserted {
        write_suppression_store(&app, &store)?;
        log::info!("[glyph lint] suppress added cwd={}", key);
    }
    Ok(())
}

#[tauri::command]
pub async fn glyph_lint_unsuppress(app: AppHandle, cwd: String) -> Result<(), String> {
    let key = path_key(Path::new(&cwd));
    let mut store = read_suppression_store(&app)?;
    if store.remove(&key) {
        write_suppression_store(&app, &store)?;
        log::info!("[glyph lint] suppress removed cwd={}", key);
    }
    Ok(())
}

// ───────────────────────── helpers ─────────────────────────

fn validate_cwd(cwd: &str) -> Result<PathBuf, String> {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return Err("Empty cwd.".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(format!("cwd must be absolute, got: {}", trimmed));
    }
    if !path.is_dir() {
        return Err(format!("cwd is not a directory: {}", trimmed));
    }
    Ok(path)
}

// Treat any of these as "config present":
//   eslint.config.{js,mjs,cjs,ts}, .eslintrc{,.json,.js,.cjs,.yml,.yaml}.
fn scan_for_eslint_config(root: &Path) -> bool {
    const FLAT: &[&str] = &[
        "eslint.config.js",
        "eslint.config.mjs",
        "eslint.config.cjs",
        "eslint.config.ts",
    ];
    const LEGACY: &[&str] = &[
        ".eslintrc",
        ".eslintrc.json",
        ".eslintrc.js",
        ".eslintrc.cjs",
        ".eslintrc.yml",
        ".eslintrc.yaml",
    ];
    FLAT.iter().chain(LEGACY.iter()).any(|n| root.join(n).is_file())
}

// Returns (has_eslint_dep, package_manager_pin_from_packageManager_field).
fn scan_package_json(root: &Path) -> (bool, Option<String>) {
    let pkg_path = root.join("package.json");
    let raw = match std::fs::read_to_string(&pkg_path) {
        Ok(s) => s,
        Err(_) => return (false, None),
    };
    let json: Value = match serde_json::from_str(&raw) {
        Ok(j) => j,
        Err(_) => return (false, None),
    };
    let has_dep = ["dependencies", "devDependencies", "peerDependencies"]
        .iter()
        .any(|section| {
            json.get(section)
                .and_then(|v| v.get("eslint"))
                .is_some()
        });
    let pin = json
        .get("packageManager")
        .and_then(|v| v.as_str())
        .and_then(|s| s.split('@').next())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| matches!(s.as_str(), "npm" | "pnpm" | "yarn" | "bun"));
    (has_dep, pin)
}

fn pick_package_manager_from_lockfile(root: &Path) -> Option<String> {
    if root.join("pnpm-lock.yaml").is_file() {
        return Some("pnpm".to_string());
    }
    if root.join("yarn.lock").is_file() {
        return Some("yarn".to_string());
    }
    if root.join("bun.lockb").is_file() || root.join("bun.lock").is_file() {
        return Some("bun".to_string());
    }
    if root.join("package-lock.json").is_file() {
        return Some("npm".to_string());
    }
    None
}

fn detect_framework(root: &Path) -> String {
    let pkg_path = root.join("package.json");
    let Ok(raw) = std::fs::read_to_string(&pkg_path) else {
        return "ts".to_string();
    };
    let Ok(json) = serde_json::from_str::<Value>(&raw) else {
        return "ts".to_string();
    };
    let has = |name: &str| -> bool {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|s| json.get(s).and_then(|v| v.get(name)).is_some())
    };
    if has("next") {
        return "next".to_string();
    }
    if has("react") && has("vite") {
        return "vite-react".to_string();
    }
    if has("react") {
        return "react".to_string();
    }
    if has("typescript") {
        return "ts".to_string();
    }
    "js".to_string()
}

fn normalize_package_manager(pm: &str) -> Result<String, String> {
    let lower = pm.trim().to_lowercase();
    match lower.as_str() {
        "npm" | "pnpm" | "yarn" | "bun" => Ok(lower),
        _ => Err(format!("Unsupported package manager: {}", pm)),
    }
}

// `npm i -D ...`, `pnpm add -D ...`, `yarn add --dev ...`, `bun add -d ...`.
fn install_args_for(pm: &str, packages: &[String]) -> Vec<String> {
    let mut args: Vec<String> = match pm {
        "npm" => vec!["install".into(), "--save-dev".into()],
        "pnpm" => vec!["add".into(), "--save-dev".into()],
        "yarn" => vec!["add".into(), "--dev".into()],
        "bun" => vec!["add".into(), "-d".into()],
        _ => vec!["install".into(), "--save-dev".into()],
    };
    args.extend(packages.iter().cloned());
    args
}

// Conservative npm-package-name validator. Allows scoped packages
// (`@scope/name`), version pins (`name@^1.2.3`), and the usual chars.
// Rejects anything with whitespace, shell metacharacters, or path
// separators.
fn looks_like_npm_pkg(s: &str) -> bool {
    if s.is_empty() || s.len() > 214 {
        return false;
    }
    s.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(c, '@' | '/' | '-' | '_' | '.' | '^' | '~' | '*' | '>' | '<' | '=')
    })
}

fn patch_package_json_lint_script(root: &Path) -> Result<(), String> {
    let pkg_path = root.join("package.json");
    let raw = std::fs::read_to_string(&pkg_path)
        .map_err(|e| format!("read package.json: {}", e))?;
    let mut json: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("parse package.json: {}", e))?;
    let scripts = json
        .as_object_mut()
        .ok_or_else(|| "package.json is not an object".to_string())?
        .entry("scripts")
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    let scripts_obj = scripts
        .as_object_mut()
        .ok_or_else(|| "scripts is not an object".to_string())?;
    if scripts_obj.contains_key("lint") {
        log::info!("[glyph lint] add lint script skipped: already set");
        return Ok(());
    }
    scripts_obj.insert("lint".to_string(), Value::String("eslint .".to_string()));
    let serialized = serde_json::to_string_pretty(&json)
        .map_err(|e| format!("serialize package.json: {}", e))?;
    std::fs::write(&pkg_path, serialized)
        .map_err(|e| format!("write package.json: {}", e))?;
    log::info!("[glyph lint] add lint script wrote");
    Ok(())
}

fn suppression_store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let mut dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("no app local data dir: {}", e))?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("could not create app local data dir: {}", e))?;
    dir.push(SUPPRESS_STORE_FILE);
    Ok(dir)
}

fn read_suppression_store(app: &AppHandle) -> Result<BTreeSet<String>, String> {
    let path = suppression_store_path(app)?;
    if !path.exists() {
        return Ok(BTreeSet::new());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("read suppression store: {}", e))?;
    if raw.trim().is_empty() {
        return Ok(BTreeSet::new());
    }
    let list: Vec<String> = serde_json::from_str(&raw)
        .map_err(|e| format!("parse suppression store: {}", e))?;
    Ok(list.into_iter().collect())
}

fn write_suppression_store(
    app: &AppHandle,
    store: &BTreeSet<String>,
) -> Result<(), String> {
    let path = suppression_store_path(app)?;
    let list: Vec<&String> = store.iter().collect();
    let serialized = serde_json::to_string_pretty(&list)
        .map_err(|e| format!("serialize suppression store: {}", e))?;
    // Atomic-ish write: tmp+rename so a crash mid-write can't leave a
    // half-written JSON file the next launch can't parse.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serialized)
        .map_err(|e| format!("write suppression store tmp: {}", e))?;
    std::fs::rename(&tmp, &path)
        .map_err(|e| format!("rename suppression store: {}", e))?;
    Ok(())
}

fn is_suppressed(app: &AppHandle, path: &Path) -> Result<bool, String> {
    let store = read_suppression_store(app)?;
    Ok(store.contains(&path_key(path)))
}

// Normalize a cwd for comparison: canonicalize when possible (collapses
// trailing slashes, symlinks, case differences on Windows), fall back
// to the raw string. Lowercase on Windows because `C:\X` and `c:\x`
// point to the same directory.
fn path_key(path: &Path) -> String {
    let raw = path
        .canonicalize()
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    if cfg!(target_os = "windows") {
        raw.to_lowercase()
    } else {
        raw
    }
}

// ───────────────────────── preset catalog ─────────────────────────
//
// One source of truth for what we offer. Lives in code rather than a
// JSON file because the configs reference each project's own
// dependencies (`eslint-config-next`, `typescript-eslint`) and we want
// the install package list to stay in lockstep with the config file
// we write — drift between them is exactly what was hurting us before.

pub fn presets_ranked_for(framework: &str) -> Vec<LintPreset> {
    let all = all_presets();
    let mut ordered: Vec<LintPreset> = Vec::new();
    let priority: &[&str] = match framework {
        "next" => &["next", "react", "ts", "js"],
        "vite-react" => &["vite-react", "react", "ts", "js"],
        "react" => &["react", "vite-react", "ts", "js"],
        "ts" => &["ts", "react", "vite-react", "js"],
        _ => &["js", "ts"],
    };
    for id in priority {
        if let Some(p) = all.iter().find(|p| p.id == *id) {
            ordered.push(p.clone());
        }
    }
    ordered
}

fn all_presets() -> Vec<LintPreset> {
    vec![
        // Next.js: official preset. `eslint-config-next/core-web-vitals`
        // is what `create-next-app` generates; the typescript chunk is
        // additive and harmless even without TS in the project (it
        // gates on file extension).
        LintPreset {
            id: "next".to_string(),
            label: "Next.js (eslint-config-next)".to_string(),
            packages: vec![
                "eslint".to_string(),
                "eslint-config-next".to_string(),
            ],
            config_content: NEXT_CONFIG.to_string(),
        },
        // Vite + React + TS: mirrors Glyph's own eslint.config.js. The
        // ruleset is intentionally lean — strict enough to catch real
        // bugs (`no-unused-vars` via tseslint, exhaustive-deps via
        // react-hooks) without nagging on style.
        LintPreset {
            id: "vite-react".to_string(),
            label: "Vite + React + TypeScript".to_string(),
            packages: vec![
                "eslint".to_string(),
                "@eslint/js".to_string(),
                "typescript-eslint".to_string(),
                "eslint-plugin-react-hooks".to_string(),
                "eslint-plugin-react-refresh".to_string(),
                "globals".to_string(),
            ],
            config_content: VITE_REACT_CONFIG.to_string(),
        },
        // Plain React (no Vite): drops react-refresh which is Vite-
        // specific. Hooks plugin still wins us the most-common-React-
        // bug coverage.
        LintPreset {
            id: "react".to_string(),
            label: "React + TypeScript".to_string(),
            packages: vec![
                "eslint".to_string(),
                "@eslint/js".to_string(),
                "typescript-eslint".to_string(),
                "eslint-plugin-react-hooks".to_string(),
                "globals".to_string(),
            ],
            config_content: REACT_CONFIG.to_string(),
        },
        // TypeScript without React.
        LintPreset {
            id: "ts".to_string(),
            label: "TypeScript".to_string(),
            packages: vec![
                "eslint".to_string(),
                "@eslint/js".to_string(),
                "typescript-eslint".to_string(),
                "globals".to_string(),
            ],
            config_content: TS_CONFIG.to_string(),
        },
        // Plain JavaScript.
        LintPreset {
            id: "js".to_string(),
            label: "JavaScript".to_string(),
            packages: vec![
                "eslint".to_string(),
                "@eslint/js".to_string(),
                "globals".to_string(),
            ],
            config_content: JS_CONFIG.to_string(),
        },
    ]
}

// Config blobs — kept as &'static str so they ship inside the binary
// (no resource-load surprises). Each one writes a flat-config file at
// the project root; the contents are valid as of ESLint v9/v10.

const NEXT_CONFIG: &str = r#"// Generated by Glyph (lint auto-setup).
// Next.js flat config — see https://nextjs.org/docs/app/api-reference/config/eslint
import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'

export default defineConfig([
  ...nextVitals,
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts']),
])
"#;

const VITE_REACT_CONFIG: &str = r#"// Generated by Glyph (lint auto-setup).
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'build', 'node_modules']),
  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
])
"#;

const REACT_CONFIG: &str = r#"// Generated by Glyph (lint auto-setup).
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'build', 'node_modules']),
  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
])
"#;

const TS_CONFIG: &str = r#"// Generated by Glyph (lint auto-setup).
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'build', 'node_modules']),
  {
    files: ['**/*.{ts,js}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
])
"#;

const JS_CONFIG: &str = r#"// Generated by Glyph (lint auto-setup).
import js from '@eslint/js'
import globals from 'globals'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'build', 'node_modules']),
  {
    files: ['**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
])
"#;

// ───────────────────────── tests ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    static SCRATCH_COUNTER: AtomicU32 = AtomicU32::new(0);

    fn scratch_dir(tag: &str) -> PathBuf {
        let n = SCRATCH_COUNTER.fetch_add(1, Ordering::SeqCst);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("glyph-lint-test-{}-{}-{}", tag, pid, n));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn write_pkg(dir: &Path, body: &str) {
        fs::write(dir.join("package.json"), body).unwrap();
    }

    #[test]
    fn scan_for_config_finds_flat() {
        let dir = scratch_dir("cfg-flat");
        fs::write(dir.join("eslint.config.js"), "export default []").unwrap();
        assert!(scan_for_eslint_config(&dir));
    }

    #[test]
    fn scan_for_config_finds_legacy() {
        let dir = scratch_dir("cfg-legacy");
        fs::write(dir.join(".eslintrc.json"), "{}").unwrap();
        assert!(scan_for_eslint_config(&dir));
    }

    #[test]
    fn scan_for_config_negative() {
        let dir = scratch_dir("cfg-none");
        assert!(!scan_for_eslint_config(&dir));
    }

    #[test]
    fn package_json_eslint_dep_in_devdeps() {
        let dir = scratch_dir("pkg-dev");
        write_pkg(&dir, r#"{"devDependencies":{"eslint":"^9"}}"#);
        let (has_dep, _) = scan_package_json(&dir);
        assert!(has_dep);
    }

    #[test]
    fn package_json_eslint_dep_in_deps() {
        let dir = scratch_dir("pkg-deps");
        write_pkg(&dir, r#"{"dependencies":{"eslint":"^9"}}"#);
        let (has_dep, _) = scan_package_json(&dir);
        assert!(has_dep);
    }

    #[test]
    fn package_json_no_eslint() {
        let dir = scratch_dir("pkg-none");
        write_pkg(&dir, r#"{"dependencies":{"react":"^19"}}"#);
        let (has_dep, _) = scan_package_json(&dir);
        assert!(!has_dep);
    }

    #[test]
    fn package_manager_pin_parsed() {
        let dir = scratch_dir("pkg-pin");
        write_pkg(&dir, r#"{"packageManager":"pnpm@9.1.0"}"#);
        let (_, pin) = scan_package_json(&dir);
        assert_eq!(pin.as_deref(), Some("pnpm"));
    }

    #[test]
    fn package_manager_pin_ignored_when_garbage() {
        let dir = scratch_dir("pkg-pin-bad");
        write_pkg(&dir, r#"{"packageManager":"weirdpm@1"}"#);
        let (_, pin) = scan_package_json(&dir);
        assert!(pin.is_none());
    }

    #[test]
    fn lockfile_pm_pnpm() {
        let dir = scratch_dir("lock-pnpm");
        fs::write(dir.join("pnpm-lock.yaml"), "").unwrap();
        assert_eq!(pick_package_manager_from_lockfile(&dir).as_deref(), Some("pnpm"));
    }

    #[test]
    fn lockfile_pm_yarn_wins_over_npm() {
        let dir = scratch_dir("lock-yarn");
        fs::write(dir.join("yarn.lock"), "").unwrap();
        fs::write(dir.join("package-lock.json"), "{}").unwrap();
        // Yarn check runs before npm, so yarn wins. Matches the priority
        // order users expect (the more-specific lockfile is the active one).
        assert_eq!(pick_package_manager_from_lockfile(&dir).as_deref(), Some("yarn"));
    }

    #[test]
    fn lockfile_pm_none() {
        let dir = scratch_dir("lock-none");
        assert!(pick_package_manager_from_lockfile(&dir).is_none());
    }

    #[test]
    fn framework_next() {
        let dir = scratch_dir("fw-next");
        write_pkg(&dir, r#"{"dependencies":{"next":"15.0.0","react":"19"}}"#);
        assert_eq!(detect_framework(&dir), "next");
    }

    #[test]
    fn framework_vite_react() {
        let dir = scratch_dir("fw-vite");
        write_pkg(
            &dir,
            r#"{"dependencies":{"react":"19"},"devDependencies":{"vite":"6"}}"#,
        );
        assert_eq!(detect_framework(&dir), "vite-react");
    }

    #[test]
    fn framework_react_only() {
        let dir = scratch_dir("fw-react");
        write_pkg(&dir, r#"{"dependencies":{"react":"19"}}"#);
        assert_eq!(detect_framework(&dir), "react");
    }

    #[test]
    fn framework_ts_only() {
        let dir = scratch_dir("fw-ts");
        write_pkg(&dir, r#"{"devDependencies":{"typescript":"5"}}"#);
        assert_eq!(detect_framework(&dir), "ts");
    }

    #[test]
    fn framework_js_default() {
        let dir = scratch_dir("fw-js");
        write_pkg(&dir, r#"{"dependencies":{"lodash":"4"}}"#);
        assert_eq!(detect_framework(&dir), "js");
    }

    #[test]
    fn install_args_npm() {
        let args = install_args_for("npm", &["eslint".to_string()]);
        assert_eq!(args, vec!["install", "--save-dev", "eslint"]);
    }

    #[test]
    fn install_args_pnpm() {
        let args = install_args_for("pnpm", &["eslint".to_string()]);
        assert_eq!(args, vec!["add", "--save-dev", "eslint"]);
    }

    #[test]
    fn install_args_bun() {
        let args = install_args_for("bun", &["eslint".to_string()]);
        assert_eq!(args, vec!["add", "-d", "eslint"]);
    }

    #[test]
    fn pkg_name_validator_accepts_scoped_versioned() {
        assert!(looks_like_npm_pkg("@eslint/js"));
        assert!(looks_like_npm_pkg("eslint-config-next"));
        assert!(looks_like_npm_pkg("eslint@^10.0.0"));
        assert!(looks_like_npm_pkg("typescript-eslint"));
    }

    #[test]
    fn pkg_name_validator_rejects_shell_injection() {
        assert!(!looks_like_npm_pkg("eslint;rm -rf /"));
        assert!(!looks_like_npm_pkg("eslint && echo pwned"));
        assert!(!looks_like_npm_pkg("eslint `whoami`"));
        assert!(!looks_like_npm_pkg("eslint $HOME"));
        assert!(!looks_like_npm_pkg("eslint\nrm"));
        assert!(!looks_like_npm_pkg(""));
    }

    #[test]
    fn patch_package_json_adds_script_when_missing() {
        let dir = scratch_dir("script-add");
        write_pkg(&dir, r#"{"name":"x"}"#);
        patch_package_json_lint_script(&dir).unwrap();
        let raw = fs::read_to_string(dir.join("package.json")).unwrap();
        assert!(raw.contains("\"lint\""));
        assert!(raw.contains("\"eslint .\""));
    }

    #[test]
    fn patch_package_json_leaves_existing_script_alone() {
        let dir = scratch_dir("script-existing");
        write_pkg(
            &dir,
            r#"{"name":"x","scripts":{"lint":"custom-lint --whatever"}}"#,
        );
        patch_package_json_lint_script(&dir).unwrap();
        let raw = fs::read_to_string(dir.join("package.json")).unwrap();
        assert!(raw.contains("custom-lint --whatever"));
    }

    #[test]
    fn presets_ranked_for_next_puts_next_first() {
        let ranked = presets_ranked_for("next");
        assert_eq!(ranked.first().unwrap().id, "next");
    }

    #[test]
    fn presets_ranked_for_unknown_falls_back_to_js() {
        let ranked = presets_ranked_for("weird-fw");
        assert_eq!(ranked.first().unwrap().id, "js");
    }
}
