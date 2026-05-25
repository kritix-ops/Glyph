// User-memory loader: reads `~/.claude/CLAUDE.md` (+ `@`-imports + a
// top-level `rules/*.md` directory) and renders the merged text as a
// single string to be appended to `claude`'s `--append-system-prompt`.
//
// Why this exists: Glyph spawns claude with `--setting-sources project,
// local` (Phase 0.6 isolation — prevents the user's terminal-mode
// `apiKeyHelper` and `hooks` from firing inside Glyph). The side effect
// is that the CLI never loads the user-level CLAUDE.md. This module is
// the targeted fix that restores user-memory loading without re-enabling
// the dangerous fields.
//
// See `_plans/2026-05-24-global-claude-md-loading.md` for the design,
// rejected alternatives (B: add `user` to setting-sources; C: synthesize
// sanitized user settings.json), and the security analysis.
//
// The CLI's own memory loader is the canonical reference for what to
// include; the Anthropic docs (verified via Context7) say:
//   • `~/.claude/CLAUDE.md` is the user-level memory file.
//   • Imports use `@<path>` syntax; recursion is bounded and cycle-safe.
//   • `.claude/rules/*.md` is loaded at the project level (and by
//     observed behavior, at the user level too — Yoav's
//     `~/.claude/rules/context7.md` is in his sessions today).
//
// What we deliberately do NOT load: user-level skills, agents,
// permissions, hooks, apiKeyHelper, env. Those re-introduce the
// isolation concerns Phase 0.6 was designed to prevent.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Instant;
use tauri::{AppHandle, Manager};

// Hard cap on the total bytes injected into `--append-system-prompt`.
// Yoav's CLAUDE.md is ~14 KiB; 128 KiB is generous headroom. The cap
// exists to defend against a runaway `@`-import (a symlink loop the
// cycle detector somehow missed, or a multi-MB file pointed at by
// mistake). When hit, we append a clear `[...truncated...]` marker so
// the situation is visible from logs alone.
const MAX_INJECTED_BYTES: usize = 128 * 1024;

// Depth ceiling for `@`-import recursion. Matches the CLI's documented
// behavior. Five levels is enough for any reasonable rules-file layout
// and shallow enough that a pathological chain bottoms out fast.
const MAX_IMPORT_DEPTH: usize = 5;

// Public entry point used by every claude-spawn site. Returns:
//   • `Some(text)` if any user-memory content was found.
//   • `None` if the user has nothing to load (no CLAUDE.md, no rules
//     dir, no readable files). Callers append nothing in that case —
//     no need to differentiate empty from absent.
//
// The function is sync (filesystem reads only) so it can be called
// inline from the async spawn paths without an `await` ceremony. Reads
// are small and infrequent (once per spawn); blocking the spawn task
// for a few ms is fine.
pub fn load_user_memory_prompt(app: &AppHandle) -> Option<String> {
    let home = match home_dir(app) {
        Some(h) => h,
        None => {
            log::warn!("[user-memory] no home dir resolved; skipping load");
            return None;
        }
    };
    load_user_memory_prompt_from_home(&home)
}

// Test-friendly inner: takes an explicit home dir so cargo tests can
// build a temp tree and exercise the loader end-to-end without needing
// a Tauri AppHandle. Production code calls the wrapper above.
pub fn load_user_memory_prompt_from_home(home: &Path) -> Option<String> {
    let started = Instant::now();
    let claude_dir = home.join(".claude");
    log::info!(
        "[user-memory] load start home={}",
        home.display()
    );

    let mut sections: Vec<String> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut files_read: usize = 0;
    let mut visited: HashSet<PathBuf> = HashSet::new();

    // 1) Main user CLAUDE.md (recursively expand any @-imports).
    let main_path = claude_dir.join("CLAUDE.md");
    match read_with_imports(&main_path, 0, &mut visited, home) {
        Some(content) => {
            log::info!(
                "[user-memory] CLAUDE.md found bytes={} path={}",
                content.len(),
                main_path.display()
            );
            total_bytes += content.len();
            files_read += 1;
            sections.push(format!(
                "## From ~/.claude/CLAUDE.md\n\n{}",
                content
            ));
        }
        None => {
            log::info!(
                "[user-memory] CLAUDE.md missing path={}",
                main_path.display()
            );
        }
    }

    // 2) Top-level *.md inside ~/.claude/rules/. Sorted lex for stable
    //    ordering across runs. We do NOT recurse into subdirectories —
    //    no documented spec there, and we don't want to surprise users
    //    by reading files they didn't intend Glyph to see.
    let rules_dir = claude_dir.join("rules");
    if let Some(rule_files) = list_rule_files(&rules_dir) {
        log::info!(
            "[user-memory] rules dir found count={} path={}",
            rule_files.len(),
            rules_dir.display()
        );
        for rule_path in rule_files {
            if let Some(content) = read_with_imports(&rule_path, 0, &mut visited, home) {
                let name = rule_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("rule.md");
                total_bytes += content.len();
                files_read += 1;
                sections.push(format!(
                    "## From ~/.claude/rules/{}\n\n{}",
                    name, content
                ));
            }
        }
    }

    if sections.is_empty() {
        log::info!(
            "[user-memory] load done total_bytes=0 files=0 duration_ms={}",
            started.elapsed().as_millis()
        );
        return None;
    }

    // Wrap with a header so any debug dump makes it obvious where the
    // text came from. The CLI sees this as part of the system prompt;
    // the marker also helps the model recognize it as user-authored
    // standing instructions vs. Glyph harness instructions.
    let body = sections.join("\n\n---\n\n");
    let mut rendered = format!(
        "# Glyph: user memory (loaded from ~/.claude/CLAUDE.md and ~/.claude/rules/)\n\n{}",
        body
    );

    let original_len = rendered.len();
    if rendered.len() > MAX_INJECTED_BYTES {
        // Char-boundary-safe truncation: walk backwards from the byte
        // cap to the nearest valid UTF-8 boundary before slicing. A
        // raw `truncate(MAX_INJECTED_BYTES)` would panic on a multi-
        // byte char (Hebrew rules files in Yoav's setup specifically).
        let mut cut = MAX_INJECTED_BYTES;
        while cut > 0 && !rendered.is_char_boundary(cut) {
            cut -= 1;
        }
        rendered.truncate(cut);
        rendered.push_str("\n\n[...truncated by Glyph at 128 KiB to keep prompts sane...]");
        log::warn!(
            "[user-memory] truncated at {} bytes original={}",
            MAX_INJECTED_BYTES,
            original_len
        );
    }

    log::info!(
        "[user-memory] load done total_bytes={} files={} duration_ms={}",
        total_bytes,
        files_read,
        started.elapsed().as_millis()
    );
    Some(rendered)
}

// Resolve the user's home directory via Tauri's path resolver. Falls
// back to the `USERPROFILE` / `HOME` env var so this still works in
// CI / headless / unit-test contexts where Tauri's resolver isn't
// fully wired. Returns None if neither route yields a path — the
// caller then skips loading entirely (rule 1: never invent a path).
fn home_dir(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(p) = app.path().home_dir() {
        return Some(p);
    }
    if let Ok(p) = std::env::var("USERPROFILE") {
        if !p.is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    if let Ok(p) = std::env::var("HOME") {
        if !p.is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    None
}

// Read a single memory file and inline-expand any `@<path>` imports
// it contains. Returns None if the file is missing or unreadable —
// the caller logs and continues.
//
// `depth` is the current recursion depth (starts at 0). `visited`
// is the canonicalized path set used for cycle detection across the
// entire load (not just within one file).
fn read_with_imports(
    path: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    home: &Path,
) -> Option<String> {
    if depth > MAX_IMPORT_DEPTH {
        log::warn!(
            "[user-memory] @-import depth cap hit path={}",
            path.display()
        );
        return None;
    }
    let canonical = path.canonicalize().ok();
    if let Some(ref c) = canonical {
        if !visited.insert(c.clone()) {
            log::warn!(
                "[user-memory] @-import cycle skipped path={}",
                path.display()
            );
            return None;
        }
    }
    let raw = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(_) => return None,
    };

    // Expand @-imports inline. We walk the file line-by-line; on each
    // line we scan for `@<path>` tokens and replace them with the
    // imported file's contents (recursively). Tokens that don't resolve
    // to a readable file are left in place (matches CLI behavior — the
    // string `@README.md` in prose stays as prose if the file is gone).
    let mut out = String::with_capacity(raw.len());
    for line in raw.split_inclusive('\n') {
        match expand_imports_in_line(line, path, depth, visited, home) {
            Some(expanded) => out.push_str(&expanded),
            None => out.push_str(line),
        }
    }
    Some(out)
}

// Walk one line, replacing each `@<path>` token with the imported
// file's body. Returns `Some(rewritten)` if any expansion happened,
// `None` if the line had no imports (lets the caller skip an alloc).
fn expand_imports_in_line(
    line: &str,
    importing_file: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    home: &Path,
) -> Option<String> {
    if !line.contains('@') {
        return None;
    }
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    let mut had_import = false;
    while i < bytes.len() {
        if bytes[i] != b'@' {
            out.push(bytes[i] as char);
            i += 1;
            continue;
        }
        // `@` at position i. Check it's at a token start (preceded by
        // whitespace, line start, or a bullet marker like `-`/`*`/`>`).
        // This avoids matching emails (`name@host`) and similar.
        let prev = if i == 0 { b' ' } else { bytes[i - 1] };
        let is_token_start = matches!(
            prev,
            b' ' | b'\t' | b'\n' | b'\r' | b'-' | b'*' | b'>' | b'(' | b'['
        );
        if !is_token_start {
            out.push('@');
            i += 1;
            continue;
        }
        // Consume the path that follows. Stop at whitespace, end-of-line,
        // or a closing bracket / paren. Backticks and commas also end
        // the path (markdown-prose-safe).
        let start = i + 1;
        let mut end = start;
        while end < bytes.len() {
            let b = bytes[end];
            if matches!(
                b,
                b' ' | b'\t' | b'\n' | b'\r' | b')' | b']' | b'`' | b',' | b';'
            ) {
                break;
            }
            end += 1;
        }
        if end == start {
            // Lone `@` followed by nothing path-like; pass through.
            out.push('@');
            i += 1;
            continue;
        }
        let raw_path = &line[start..end];
        // Only treat as an import if the first char looks pathy.
        let first = raw_path.chars().next().unwrap_or(' ');
        let looks_pathy = first == '~'
            || first == '/'
            || first == '\\'
            || first == '.'
            || (first.is_ascii_alphabetic()
                && (raw_path.contains('/') || raw_path.contains('\\') || raw_path.ends_with(".md")));
        if !looks_pathy {
            // Probably `@CamelCase` mention in prose; pass through.
            out.push('@');
            i += 1;
            continue;
        }
        let resolved = resolve_import_path(raw_path, importing_file, home);
        match read_with_imports(&resolved, depth + 1, visited, home) {
            Some(content) => {
                log::info!(
                    "[user-memory] @-import resolved depth={} path={} bytes={}",
                    depth + 1,
                    resolved.display(),
                    content.len()
                );
                // Inline content surrounded by separators so it's
                // visually distinct in the merged prompt.
                out.push_str("\n\n<!-- @import: ");
                out.push_str(raw_path);
                out.push_str(" -->\n");
                out.push_str(content.trim_end());
                out.push_str("\n<!-- end @import -->\n\n");
                had_import = true;
                i = end;
                continue;
            }
            None => {
                if !resolved.starts_with(home) {
                    log::info!(
                        "[user-memory] @-import outside-home skipped path={}",
                        resolved.display()
                    );
                } else {
                    log::warn!(
                        "[user-memory] @-import missing depth={} path={}",
                        depth + 1,
                        resolved.display()
                    );
                }
                // Leave the token verbatim so prose mentions aren't
                // silently mangled.
                out.push('@');
                out.push_str(raw_path);
                i = end;
                continue;
            }
        }
    }
    if had_import {
        Some(out)
    } else {
        None
    }
}

// Expand `~` to the user's home directory and resolve relative paths
// against the importing file's parent. Returns an absolute (but
// possibly non-canonical) path; canonicalization happens in
// `read_with_imports` where it's needed for cycle detection.
fn resolve_import_path(raw: &str, importing_file: &Path, home: &Path) -> PathBuf {
    if let Some(stripped) = raw.strip_prefix("~/") {
        return home.join(stripped);
    }
    if raw == "~" {
        return home.to_path_buf();
    }
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        return p;
    }
    let parent = importing_file
        .parent()
        .unwrap_or_else(|| Path::new("."));
    parent.join(p)
}

// List `*.md` files directly inside `~/.claude/rules/`, sorted by
// filename for stable ordering. Returns None if the directory doesn't
// exist or isn't readable — distinct from `Some(vec![])` (directory
// exists but is empty), though the caller treats both the same way.
fn list_rule_files(dir: &Path) -> Option<Vec<PathBuf>> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut files: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let path = e.path();
            if !path.is_file() {
                return None;
            }
            match path.extension().and_then(|s| s.to_str()) {
                Some("md") | Some("MD") => Some(path),
                _ => None,
            }
        })
        .collect();
    files.sort();
    Some(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    // Each test gets its own scratch directory so they don't step on
    // each other when cargo runs them in parallel. We don't pull in
    // the `tempfile` crate to avoid widening Glyph's dep tree for
    // tests alone — std::env::temp_dir + a process-unique counter is
    // enough for this module's needs.
    static SCRATCH_COUNTER: AtomicU32 = AtomicU32::new(0);
    fn scratch_home(tag: &str) -> PathBuf {
        let n = SCRATCH_COUNTER.fetch_add(1, Ordering::SeqCst);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("glyph-user-memory-test-{}-{}-{}", tag, pid, n));
        // Clean slate even if a previous run crashed before cleanup.
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join(".claude")).unwrap();
        path
    }

    #[test]
    fn returns_none_when_no_files_exist() {
        let home = scratch_home("none");
        let out = load_user_memory_prompt_from_home(&home);
        assert!(out.is_none());
    }

    #[test]
    fn loads_main_claude_md() {
        let home = scratch_home("main");
        fs::write(
            home.join(".claude").join("CLAUDE.md"),
            "RULE_MARKER_ALPHA",
        )
        .unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        assert!(out.contains("RULE_MARKER_ALPHA"), "got: {}", out);
        assert!(out.contains("From ~/.claude/CLAUDE.md"));
    }

    #[test]
    fn loads_rules_directory_alphabetically() {
        let home = scratch_home("rules");
        let rules = home.join(".claude").join("rules");
        fs::create_dir_all(&rules).unwrap();
        fs::write(rules.join("b.md"), "MARKER_B").unwrap();
        fs::write(rules.join("a.md"), "MARKER_A").unwrap();
        fs::write(rules.join("ignored.txt"), "MARKER_C").unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        assert!(out.contains("MARKER_A"));
        assert!(out.contains("MARKER_B"));
        assert!(!out.contains("MARKER_C"));
        let pos_a = out.find("MARKER_A").unwrap();
        let pos_b = out.find("MARKER_B").unwrap();
        assert!(pos_a < pos_b, "rules should be sorted alphabetically");
    }

    #[test]
    fn expands_at_imports() {
        let home = scratch_home("imports");
        let claude = home.join(".claude");
        fs::create_dir_all(claude.join("rules")).unwrap();
        fs::write(
            claude.join("CLAUDE.md"),
            "Top rule.\n@~/.claude/rules/extra.md\nAfter import.",
        )
        .unwrap();
        fs::write(claude.join("rules").join("extra.md"), "IMPORTED_BODY").unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        // The rules/*.md walk also loads extra.md on its own; the
        // import path is what we're testing here. The content should
        // appear inside the CLAUDE.md section (with the @-import
        // comment marker) AND inside the rules section.
        assert!(out.contains("IMPORTED_BODY"));
        assert!(out.contains("<!-- @import: ~/.claude/rules/extra.md -->"));
    }

    #[test]
    fn detects_import_cycles() {
        let home = scratch_home("cycle");
        let claude = home.join(".claude");
        fs::write(claude.join("CLAUDE.md"), "@~/.claude/a.md").unwrap();
        fs::write(claude.join("a.md"), "A_MARKER @~/.claude/b.md").unwrap();
        fs::write(claude.join("b.md"), "B_MARKER @~/.claude/a.md").unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        // Both files are read once; the second visit short-circuits.
        // We assert that the loader returned (didn't infinite-loop or
        // panic) and that both markers appear at least once.
        assert!(out.contains("A_MARKER"));
        assert!(out.contains("B_MARKER"));
    }

    #[test]
    fn leaves_email_addresses_alone() {
        let home = scratch_home("email");
        fs::write(
            home.join(".claude").join("CLAUDE.md"),
            "Contact us at info@flexelent.com for help.",
        )
        .unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        assert!(out.contains("info@flexelent.com"));
        // No fake import marker should have been injected.
        assert!(!out.contains("<!-- @import:"));
    }

    #[test]
    fn missing_import_leaves_token_verbatim() {
        let home = scratch_home("missing");
        fs::write(
            home.join(".claude").join("CLAUDE.md"),
            "Body\n@~/.claude/does-not-exist.md\nEnd",
        )
        .unwrap();
        let out = load_user_memory_prompt_from_home(&home).expect("should load");
        assert!(out.contains("@~/.claude/does-not-exist.md"));
    }

    // Smoke test against the developer's real ~/.claude/. Ignored by
    // default — only the dev running it locally has the matching
    // files, and a fresh checkout's CI box wouldn't. Run with:
    //   cargo test --lib user_memory::tests::smoke_real_home -- --ignored --nocapture
    #[test]
    #[ignore]
    fn smoke_real_home() {
        let home = match std::env::var("USERPROFILE")
            .or_else(|_| std::env::var("HOME"))
        {
            Ok(p) => PathBuf::from(p),
            Err(_) => panic!("no USERPROFILE/HOME set"),
        };
        let out = load_user_memory_prompt_from_home(&home);
        match out {
            Some(s) => {
                println!("LOADED bytes={}", s.len());
                println!("--- first 400 chars ---");
                println!("{}", s.chars().take(400).collect::<String>());
                println!("--- last 200 chars ---");
                let cs: Vec<char> = s.chars().collect();
                let start = cs.len().saturating_sub(200);
                println!("{}", cs[start..].iter().collect::<String>());
            }
            None => println!("LOADED nothing — no ~/.claude/CLAUDE.md or rules/"),
        }
    }

    #[test]
    fn resolves_tilde_paths() {
        let home = PathBuf::from("/tmp/fake-home");
        let importing = PathBuf::from("/tmp/fake-home/.claude/CLAUDE.md");
        let resolved = resolve_import_path("~/.claude/rules/x.md", &importing, &home);
        assert_eq!(
            resolved,
            PathBuf::from("/tmp/fake-home/.claude/rules/x.md")
        );
    }

    #[test]
    fn resolves_relative_against_importing_file_dir() {
        let home = PathBuf::from("/tmp/fake-home");
        let importing = PathBuf::from("/tmp/fake-home/.claude/CLAUDE.md");
        let resolved = resolve_import_path("./local.md", &importing, &home);
        assert_eq!(
            resolved,
            PathBuf::from("/tmp/fake-home/.claude/./local.md")
        );
    }
}
