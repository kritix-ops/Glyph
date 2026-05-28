---
name: Skills palette section with descriptions and source badges
description: Make the Ctrl+K palette a usable skill launcher by enriching `session.skills` from a real filesystem scan of `~/.claude/skills/` and `~/.claude/plugins/*/skills/`, surfacing descriptions and source badges per row, and adding a Settings toggle to include user-installed skills.
status: draft
created: 2026-05-28
---

# Skills palette section with descriptions and source badges

## Problem

Skills today are a half-feature in Glyph.

- The palette already has a `skill` [PaletteKind](../src/App.tsx#L886) and a [BUNDLED_SKILLS](../src/App.tsx#L1112) set, so `buildPaletteItems` sorts skills right after commands.
- But the description column for skill rows is intentionally blank ([App.tsx:3747-3757](../src/App.tsx#L3747-L3757)) because the init payload does not ship descriptions for skills.
- And the population of `session.skills` is whatever the CLI's init message lists, which (per the comment on [App.tsx:1133-1139](../src/App.tsx#L1133-L1139)) is incomplete. User-installed skills under `~/.claude/skills/` and plugin-provided skills under `~/.claude/plugins/*/skills/` may or may not surface, with no description either way.

Net effect: the user opens the palette, sees a bare skill name with no hint of what it does, no way to tell whether it came from a plugin or from their own install, and no description to scan. Yoav's complaint ("/skills should let me use them") is downstream of this: the discovery surface is technically present but unusable as a launcher.

## Goal

Turn the existing palette into a proper skill launcher by:

- Scanning `~/.claude/skills/` and `~/.claude/plugins/*/skills/` at session start to build a structured inventory of every locally-installed skill, with name, description, and source.
- Merging that inventory into `session.skills` (the existing `string[]` shape) and into a new parallel map `skillMetadata: Record<string, { description, source }>` keyed by the skill's canonical slash name.
- Letting `buildPaletteItems` surface the description from that map, and rendering a tiny source badge (`user`, `plugin:<name>`) next to the skill name in the palette row.
- Adding one Settings toggle ("Include user-installed skills in palette", default on) so a user who prefers a smaller palette can switch it off.
- Click behavior is unchanged: pick a skill row, the existing `selectPaletteItem` handler at [App.tsx:14325](../src/App.tsx#L14325) injects `/<skill-name> ` into the composer and focuses the textarea. No auto-send.

Success criteria:

- Open palette with at least one user-installed skill on disk: the skill appears, with description text, and a `user` badge.
- Open palette with the Vercel plugin installed: every `vercel:*` skill appears with the plugin's description text and a `plugin:vercel` badge.
- Picking any skill row injects `/<name> ` into the composer, cursor positioned after the trailing space, exactly like today.
- Toggling the new Settings switch off hides every non-bundled skill from the palette without restart.
- Filesystem scan completes in under 50ms on a typical install (~20 skills total). Cold-start of the app is not measurably impacted.
- Zero new dependencies. One new Tauri command, one new TypeScript helper, one new Settings entry.

## Constraints

- Additive only. No churn to `PaletteKind`, `PaletteItem`, `buildPaletteItems`, or `selectPaletteItem`. The only diff to those is that the `description` field now has a value for skill rows.
- One new field on `Session`: `skillMetadata: Record<string, { description: string; source: SkillSource }>`, defaulting to `{}` everywhere `Session` is constructed (mirrors how `liveActivity: null` was added in [_plans/2026-05-28-live-activity-indicator.md](2026-05-28-live-activity-indicator.md)).
- One new Tauri command, `list_installed_skills`, following the existing pattern in [src-tauri/src/lib.rs](../src-tauri/src/lib.rs) (signature `async fn (app: AppHandle) -> Result<Vec<InstalledSkill>, String>`).
- Filesystem reads only. No writes. No symlink traversal outside `~/.claude/`. No shelling out.
- i18n: badge labels and the new Settings toggle text live in `en.ts` + `he.ts` under a `skills` namespace.
- RTL: skill name uses `dir="auto"`; description uses `dir="auto"`; badge text is short and English (`user`, `plugin:vercel`) so no per-line detect needed there.
- No nudging the model toward skills the way TodoWrite was nudged. Skills are user-triggered surfaces only.

## Approach (recommended)

### Data shape

```ts
type SkillSource =
  | { kind: 'bundled' }                  // ships with the CLI (BUNDLED_SKILLS)
  | { kind: 'user' }                     // ~/.claude/skills/<name>/SKILL.md
  | { kind: 'plugin'; plugin: string }   // ~/.claude/plugins/<plugin>/skills/<name>/SKILL.md

interface InstalledSkill {
  name: string              // canonical palette value, e.g. "simplify" or "vercel:deploy"
  description: string       // first paragraph from SKILL.md frontmatter, truncated to 200 chars
  source: SkillSource
}

interface SkillMetadata {
  description: string
  source: SkillSource
}
```

`session.skillMetadata: Record<string, SkillMetadata>` is keyed by `name`. Lookup at palette build time is O(1).

### Backend: `list_installed_skills` Tauri command

New command in [src-tauri/src/lib.rs](../src-tauri/src/lib.rs), grouped next to other filesystem-reading commands:

```rust
#[tauri::command]
async fn list_installed_skills(app: tauri::AppHandle) -> Result<Vec<InstalledSkill>, String> {
    let claude_dir = resolve_claude_dir(&app)?;
    let mut out: Vec<InstalledSkill> = Vec::new();
    scan_skills_dir(&claude_dir.join("skills"), SkillSource::User, &mut out)?;
    scan_plugins_dir(&claude_dir.join("plugins"), &mut out)?;
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}
```

Helpers:

- `scan_skills_dir(dir, source, out)`: enumerate immediate subdirectories. For each `<dir>/<name>/SKILL.md`, parse the YAML frontmatter (existing `serde_yaml` crate if already present, otherwise the existing `serde_json::Value` based hand-roll used elsewhere in lib.rs). Pull `name` (fallback to dir name) and `description` (fallback to empty string). Push `InstalledSkill`.
- `scan_plugins_dir(dir, out)`: enumerate immediate subdirectories as plugin names. For each `<dir>/<plugin>/skills/`, recurse with `SkillSource::Plugin { plugin: plugin_name }` and prepend `<plugin>:` to each discovered skill name.
- Symlink rejection: every `read_dir` entry checks `entry.file_type()?.is_symlink()` and skips if true. No `canonicalize` calls that could escape `~/.claude/`.
- Errors: any IO error on the outer dir (`skills/`, `plugins/`) is logged and treated as "empty", not a hard failure (a fresh install may have neither). Errors on individual SKILL.md files log the path and skip the file, never abort the scan.

Observability per rule 14: `log::info!("[glyph skills scan] start dir={:?}", claude_dir)`, one summary line at the end with counts (`bundled=0 user=N plugin=M`), and `log::warn!("[glyph skills scan] skipped path={:?} reason={}", path, reason)` per skipped file.

### Frontend: wiring it in

1. **Tauri call on session init**: in the existing post-init effect (same useEffect block that already calls `load_sessions` and sibling commands), add:

   ```ts
   const installed = await invoke<InstalledSkill[]>('list_installed_skills').catch((e) => {
     console.warn('[glyph skills scan] failed', e)
     return [] as InstalledSkill[]
   })
   const skillMetadata: Record<string, SkillMetadata> = {}
   for (const s of installed) {
     skillMetadata[s.name] = { description: s.description, source: s.source }
   }
   const liveSkillNames = installed.map((s) => s.name)
   // Merge with init-time skills already on the session; dedupe.
   const skills = Array.from(new Set([...session.skills, ...liveSkillNames]))
   setSessions((prev) => prev.map((s) =>
     s.id === session.id ? { ...s, skills, skillMetadata } : s
   ))
   console.info('[glyph skills scan] merged', {
     fromInit: session.skills.length,
     fromDisk: liveSkillNames.length,
     total: skills.length,
   })
   ```

2. **`buildPaletteItems` description path** ([App.tsx:3733](../src/App.tsx#L3733)): add a `skillMetadata` argument (default `{}` so existing callers keep working). Inside the `push` helper, extend the description-by-kind switch:

   ```ts
   } else if (kind === 'skill') {
     description = skillMetadata[value]?.description
   }
   ```

   And attach the source to the `PaletteItem` so the row renderer can show a badge. Extend `PaletteItem` with an optional `badge?: string` and compute it as:

   ```ts
   const meta = skillMetadata[value]
   const badge = !meta ? 'bundled'
     : meta.source.kind === 'plugin' ? `plugin:${meta.source.plugin}`
     : meta.source.kind
   ```

3. **Palette row renderer**: find the existing row element (the JSX rendered for each `PaletteItem`) and append a small badge element after the name, only when `item.kind === 'skill' && item.badge`. Styling: `text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-neutral-200 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 ms-2`. No new component file needed.

4. **Click handler unchanged**: `selectPaletteItem` already does the right thing for skills (falls through to `setDraft(\`/${item.value} \`)` at [App.tsx:14346](../src/App.tsx#L14346)). No diff.

### Settings (rule 15)

One new toggle in the existing Settings layer. Place it in the `chat` group (skills are a chat-input concern), alongside the palette-related toggles already there.

- Field: `settings.palette.includeInstalledSkills: boolean`, default `true`.
- Effect: when off, the post-init merge step still runs (so `skillMetadata` stays populated for any skill that was already on the session), but `liveSkillNames` is filtered to only those in `BUNDLED_SKILLS` before being merged into `skills`. A toggle change re-runs the merge for the active session.
- Label (en): "Include user-installed skills in palette"
- Label (he): "כלול skills שהותקנו על ידי המשתמש בלוח הפקודות"
- Help text (en): "Scans ~/.claude/skills/ and installed plugins on session start. Turn off for a smaller palette."

Intentionally NOT exposed as settings (and why):

- Scan path: hard-coded to `~/.claude/` because that is where the CLI puts skills. Letting users point this elsewhere invites confusion and a security footgun.
- Description length cap (200 chars): a fixed limit serves the palette layout; user-tunable would be churn for no gain.
- Per-plugin enable/disable: a power-user feature. If demand surfaces, add a "Manage plugins" section later, separate from this plan.

### Security (rule 13)

- Read-only filesystem access scoped to `~/.claude/`. Resolve once via `resolve_claude_dir(&app)`, do not accept paths from the frontend.
- Reject symlinks at each directory level. Do not call `canonicalize` since that resolves them; use `file_type().is_symlink()` and skip.
- Validate skill names against `^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)?$` before pushing them into the palette. A malicious or corrupt SKILL.md cannot inject arbitrary text into the composer.
- Truncate description to 200 chars after stripping control characters. A SKILL.md with megabytes of frontmatter cannot blow up the palette or the IPC payload.
- The injected text `/${item.value} ` goes through the same composer path every other slash command uses; no new code path executes shell or CLI args based on scanned content. The string is text in a textarea until the user presses Send.
- Logs intentionally omit description content (which could contain anything from any plugin author). They log name, source, and counts only.

### Observability (rule 14)

Backend (Rust):

- `log::info!("[glyph skills scan] start")` at command entry.
- `log::info!("[glyph skills scan] done bundled={} user={} plugin={} total={}", ...)` at end.
- `log::warn!("[glyph skills scan] skipped path={:?} reason={}", path, reason)` per skipped entry (bad frontmatter, symlink, name validation failed).

Frontend (TS):

- `console.info('[glyph skills scan] merged', { fromInit, fromDisk, total })` after the merge.
- `console.warn('[glyph skills scan] failed', err)` on invoke rejection.
- `console.info('[glyph palette] selectPaletteItem', { value, kind, hasDispatcher })` already exists at [App.tsx:14327](../src/App.tsx#L14327); no change.
- `console.info('[glyph settings] skills toggle', { includeInstalledSkills })` on toggle change.

When a user reports "my skill does not show up", these four log lines pinpoint the failure to scan, parse, merge, render, or dispatch.

## Alternatives considered and rejected

- **Sidebar section with click-to-run buttons.** Bigger surface, more discoverable, but the right sidebar is already busy (Pinned, Sessions, Tasks) and the palette is exactly where users already hunt for slash commands. Adding a parallel surface fragments the UX. Rejected.
- **Dedicated overlay (like MarkdownReader).** Roomy for descriptions and source info, but one more surface to maintain and a click further from "I want to run this now." Rejected for v1; revisit if descriptions need rich rendering later.
- **All three at once.** Three surfaces sharing one data source. Maximum discoverability, 3x the UI to keep clean. Not worth it for a feature that mostly needs to fix the existing palette. Rejected.
- **Auto-send on pick.** One-click execution, but skills like `/loop`, `/schedule`, and `/review` need arguments. Auto-send without args produces useless runs and accidental clicks fire real commands. Rejected.
- **Inline argument prompt on pick.** Parse expected args from the skill description, render an inline form. Polished but fragile: skill descriptions are free-form prose, not structured. Defer.
- **CLI probe for the source of truth.** Spawn `claude --print "list your skills"` and parse stream-json. Always accurate to what the harness actually loaded, but slow (cold-start of claude per refresh), brittle to CLI changes, and an order of magnitude more code. The filesystem scan covers ~95% of real cases; defer the probe to v2 if a gap shows up.

## Lazy-user lens (rule 10)

- A user who has never opened Settings opens the palette and immediately sees skill names with descriptions and source badges. No configuration needed.
- A user who has installed a plugin from the Marketplace opens the palette and sees the plugin's skills with a `plugin:<name>` badge. No "where did these come from" confusion.
- A user who picks a skill row gets the slash command injected, cursor positioned, ready to add args or hit Send. Same muscle memory as today.
- A user who finds the palette too noisy opens Settings, clicks one toggle, the user-installed skills disappear. Restart not required.
- A user on Hebrew sees Hebrew toggle text and Hebrew help text; skill names and English descriptions remain English with per-element `dir="auto"`.

Edge cases the user should not have to think about:

- Fresh install, no `~/.claude/skills/` directory: scan returns empty, palette still works.
- Plugin without a `skills/` subfolder: skipped silently.
- SKILL.md with no frontmatter: skipped with a warn log; the user does not see a broken row.
- Duplicate skill name across two sources (user and plugin): the user-installed one wins (since the user explicitly put it there), the plugin one is dropped with a warn log.

## QA plan (rule 6)

Golden path:

- [ ] Fresh install with no `~/.claude/skills/` and no plugins: palette opens, only bundled skills show, no console errors.
- [ ] Create `~/.claude/skills/my-skill/SKILL.md` with valid frontmatter: open palette, skill appears with description and `user` badge.
- [ ] Install a plugin with skills: open palette, plugin skills appear with `plugin:<name>` badges.
- [ ] Pick a user skill, observe `/my-skill ` injected with cursor after the space.
- [ ] Pick a plugin skill (`vercel:deploy`), observe `/vercel:deploy ` injected. Label in palette shows `deploy`, badge shows `plugin:vercel` (label vs value semantics already exist at [App.tsx:3741-3742](../src/App.tsx#L3741-L3742)).

Edge cases:

- [ ] SKILL.md without `name` in frontmatter: falls back to directory name.
- [ ] SKILL.md without `description`: row shows just the name, no description column. No layout break.
- [ ] SKILL.md with 10KB description: truncated to 200 chars in palette.
- [ ] Skill name with invalid chars (`/`, spaces): rejected, skipped with a warn log, not in palette.
- [ ] Symlinked skill folder: skipped with a warn log.
- [ ] Duplicate name between user and plugin: user wins, plugin entry skipped with a warn log.
- [ ] Settings toggle off then on without restart: palette reflects change immediately.
- [ ] Locale switch to Hebrew: Settings toggle label is Hebrew, badge text stays English.

Error paths:

- [ ] `~/.claude/` does not exist: invoke returns `Ok([])`, frontend logs a `warn`, palette still works.
- [ ] Tauri invoke rejects: frontend logs `[glyph skills scan] failed`, palette still works with init-time skills only.
- [ ] Corrupted SKILL.md (non-UTF8): skipped with a warn log, scan continues.

Regression checks:

- [ ] Existing bundled skills (`/simplify`, `/review`, `/security-review`, etc.) still appear and fire correctly.
- [ ] Existing dispatcher behavior for non-skill palette items (commands, agents, plugins, mcp) unchanged.
- [ ] No new IPC commands fire on every keystroke; the scan runs once per session init and on toggle change.
- [ ] Palette open latency unchanged (the scan is async and does not gate the palette UI).

## Open questions

- What is the canonical name format for plugin skills the CLI uses? `<plugin>:<skill>` is what shows up in BUNDLED_SKILLS-adjacent code paths (`vercel:deploy`), but worth confirming against a freshly installed plugin before merging. If wrong, the dispatch path breaks for plugin skills.
- Are there any non-frontmatter SKILL.md formats? The Anthropic skill spec is YAML frontmatter today; if a community skill ships a different shape, the parser must skip it gracefully (covered by the "skipped with warn" path).
- Should the palette show a "no skills found" empty-state row when scan returns empty and bundled is the only source? Probably not (today the palette already lists bundled skills, so there is no empty state to land on), but flag during QA if it feels off.

## Files touched

- [src-tauri/src/lib.rs](../src-tauri/src/lib.rs): new `list_installed_skills` command, new `InstalledSkill` and `SkillSource` types (with `#[derive(Serialize)]`), `scan_skills_dir` + `scan_plugins_dir` helpers, command registered in the `tauri::Builder` invoke handler list. Estimated +120 lines.
- [src/App.tsx](../src/App.tsx): new `SkillMetadata` type, new `skillMetadata` field on `Session` initialized at every construction site (mirrors how `liveActivity: null` would be added), `buildPaletteItems` signature gets a `skillMetadata` arg, optional `badge?: string` on `PaletteItem`, palette row renderer gets the badge element, post-init effect adds the `list_installed_skills` invoke + merge. Estimated +60 lines.
- [src/SettingsView.tsx](../src/SettingsView.tsx): one new toggle in the `chat` group. Estimated +15 lines.
- [src/i18n/locales/en.ts](../src/i18n/locales/en.ts) and [he.ts](../src/i18n/locales/he.ts): `skills.includeInstalledSkills` label + help text. Estimated +6 lines each.

No new files.

## Future work (out of scope)

- CLI probe fallback to catch edge cases the filesystem scan misses (defer until a real gap is reported).
- Rich description rendering (markdown, links) inside the palette row.
- "Manage plugins" sub-section in Settings with per-plugin enable/disable.
- Inline argument hints parsed from skill descriptions.
- Dedicated Skills overlay (`/skills` as a Glyph-native command that opens a roomy modal).
- Sidebar Skills section (revisit if users ask for always-visible skill access without opening the palette).
