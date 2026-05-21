// Fixture replay regression test.
//
// Phase 6c of _plans/2026-05-21-phase6c-fixture-replay-and-ci.md.
//
// What this is: walks `fixtures/dispatch/` and, for every `<name>.jsonl`
// file with a sibling `<name>.expected.json`, asserts that the dispatcher
// would normalize each line into the expected `(event_key, route)` pair.
// Scope is intentionally narrow — we're testing the routing decisions
// (which handler each line hits + how the key normalises) not the
// downstream emit shapes. Going deeper would require a refactor that
// swaps `app.emit` for an injectable EventSink trait; that work is
// scoped to a future milestone.
//
// To add a fixture: drop a `.jsonl` of real (or synthetic) claude
// stream-json under fixtures/dispatch/ plus a `.expected.json` with
// the expected route sequence. The test auto-discovers new files —
// no need to register them anywhere.

use std::fs;
use std::path::PathBuf;

use app_lib::dispatch::{route_for_key, EventKey};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
struct ExpectedEvent {
    event_key: String,
    route: String,
}

#[test]
fn dispatch_fixtures_route_as_expected() {
    let mut fixtures_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    fixtures_dir.push("fixtures");
    fixtures_dir.push("dispatch");

    let entries: Vec<PathBuf> = fs::read_dir(&fixtures_dir)
        .unwrap_or_else(|e| panic!("read fixtures dir {:?}: {}", fixtures_dir, e))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("jsonl"))
        .collect();

    assert!(
        !entries.is_empty(),
        "no .jsonl fixtures found under {:?} — replay test would silently pass; refusing",
        fixtures_dir
    );

    let mut failures: Vec<String> = Vec::new();
    let mut total_fixtures = 0;
    let mut total_lines = 0;

    for jsonl_path in entries {
        total_fixtures += 1;
        let stem = jsonl_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("(no stem)")
            .to_string();
        let expected_path = jsonl_path.with_extension("expected.json");
        if !expected_path.exists() {
            failures.push(format!(
                "{}: no sibling .expected.json found",
                stem
            ));
            continue;
        }

        let jsonl_body = match fs::read_to_string(&jsonl_path) {
            Ok(s) => s,
            Err(e) => {
                failures.push(format!("{}: read .jsonl failed: {}", stem, e));
                continue;
            }
        };
        let expected_body = match fs::read_to_string(&expected_path) {
            Ok(s) => s,
            Err(e) => {
                failures.push(format!("{}: read .expected.json failed: {}", stem, e));
                continue;
            }
        };
        let expected: Vec<ExpectedEvent> = match serde_json::from_str(&expected_body) {
            Ok(v) => v,
            Err(e) => {
                failures.push(format!("{}: parse .expected.json failed: {}", stem, e));
                continue;
            }
        };

        // Each non-empty line in the .jsonl is one stream-json event;
        // compute its EventKey + route. Compare to the expected array
        // in order. Mismatch → record per-line failure with diff so
        // the human running cargo test sees exactly which fixture +
        // line drifted.
        let lines: Vec<&str> = jsonl_body
            .lines()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect();

        if lines.len() != expected.len() {
            failures.push(format!(
                "{}: line count {} != expected count {}",
                stem,
                lines.len(),
                expected.len()
            ));
            continue;
        }

        for (i, (line, exp)) in lines.iter().zip(expected.iter()).enumerate() {
            total_lines += 1;
            let json: Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(e) => {
                    failures.push(format!(
                        "{} line {}: parse stream-json failed: {}",
                        stem,
                        i + 1,
                        e
                    ));
                    continue;
                }
            };
            let key = EventKey::from_value(&json);
            let key_str = key.as_string();
            let route = route_for_key(&key);
            if key_str != exp.event_key {
                failures.push(format!(
                    "{} line {}: event_key mismatch — got {:?}, expected {:?}",
                    stem,
                    i + 1,
                    key_str,
                    exp.event_key,
                ));
            }
            if route != exp.route.as_str() {
                failures.push(format!(
                    "{} line {}: route mismatch — got {:?}, expected {:?}",
                    stem,
                    i + 1,
                    route,
                    exp.route,
                ));
            }
        }
    }

    if !failures.is_empty() {
        panic!(
            "fixture replay: {} mismatch(es) across {} fixtures / {} lines:\n  - {}",
            failures.len(),
            total_fixtures,
            total_lines,
            failures.join("\n  - ")
        );
    }
    println!(
        "fixture replay: {} fixtures / {} lines all routed as expected",
        total_fixtures, total_lines
    );
}
