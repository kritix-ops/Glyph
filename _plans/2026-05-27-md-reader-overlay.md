# Markdown Reader Overlay — Plan

**Date:** 2026-05-27
**Owner:** Yoav (with Claude)
**Status:** Draft, awaiting approval before any code is written

---

## 1. Goal

When the assistant (or the user) mentions a `.md`, `.txt`, or `.log` file in a chat message, that mention becomes a clickable link. Clicking it opens a full-screen modal reader that renders the file beautifully — RTL-aware, clean typography, no clutter, instant to close.

The originating pain (from the screenshot Yoav shared): in a Hebrew chat, the assistant said _"תוכנית מלאה כתובה ב־ `_plans/2026-05-27-betting-overhaul.md`"_. That filename is dead text. Yoav has to alt-tab to a file explorer, navigate down a tree, double-click, and the file opens in whatever editor is registered for `.md` — usually one that ignores Hebrew direction. He wants one click → in-app reader, Hebrew sections aligned right, code blocks aligned left, every block correct on its own line.

## 2. Locked decisions (from clarifying questions)

| Question | Answer |
| --- | --- |
| Which file types? | `.md` + plain text (`.txt`, `.log`) |
| Detection scope | Backticked code spans **and** plain-text paths in prose |
| Reader shape | Full-screen modal overlay (AttachmentLightbox-style) |

These are not up for debate in this plan — they were chosen with previews. The rest of this document fills in everything around them.

## 3. Non-functional bar

- **RTL per line.** Every paragraph, heading, list item, blockquote, table cell runs through `detectDir(line)` independently. No "container direction wins" shortcut. This is a project-wide invariant ([memory: detectdir Hebrew bias](../memory/feedback_detectdir_hebrew_bias.md)).
- **Clean, deliberate UI.** No gradient noise, no glassmorphism, no AI-generated look. Matches the existing Glyph chrome (dark/light themes via existing tokens, the same dimmed-backdrop approach AttachmentLightbox already uses).
- **Lazy-user friendly.** First-look intuitive. Esc closes. Click backdrop closes. Header shows file name large, full path small, and three obvious actions (open in OS, reveal in folder, close). No menus, no settings buried in the reader itself.
- **Observable from day one.** Every step gets a namespaced `console.info` log and a Rust-side `log::info!` mirror where applicable. See §9.
- **Secure by default.** No raw HTML rendering, no script execution, no path traversal exploit surface beyond what `read_file` already exposes. See §10.

## 4. UX walkthrough — golden path

1. Claude responds in Hebrew. The response contains `` `_plans/foo.md` `` inside backticks **and** a bare mention `see also notes/changelog.md` in plain prose.
2. Both mentions render as inline links. Inside RTL prose, the link inherits `dir="ltr"` (file paths are LTR) so the path renders correctly without bidi mirroring.
3. Hover shows a subtle underline + cursor change. Title attribute shows the resolved absolute path (handy when relative paths are ambiguous).
4. Yoav clicks. A modal opens with:
   - Dimmed backdrop (rgba(0,0,0,0.55), matches AttachmentLightbox).
   - Centered card, max-width 880px, max-height 90vh, rounded corners, soft shadow.
   - **Header:** filename in large weight (truncated middle-ellipsis if long), full path below in muted/mono small text, and three icon-buttons on the trailing edge: _Open with OS default_, _Reveal in folder_, _Close (Esc)_.
   - **Body:** scrollable reading column with generous padding. Markdown rendered with the same component set as chat (so Hebrew RTL per line works for free), but with reader-tuned spacing and font size.
5. Esc closes. Backdrop click closes. Reveal in folder calls existing Tauri command. Open with OS default invokes `open_with_default_app` (also already exists).

## 5. UX walkthrough — edge cases & error paths

| Scenario | Behavior |
| --- | --- |
| File doesn't exist | Modal still opens. Body shows a clear "File not found" state with the attempted path and an _Open with OS default_ fallback button. No silent fail. |
| Relative path, no active session cwd | Same as "not found" — but the explanatory text says "no workspace to resolve against". |
| File is binary (or invalid UTF-8) | Read fails. Show a "Can't preview this file" state with _Open with OS default_ button. |
| File is huge (>5 MB) | Refuse to render in-modal. Show a "File too large to preview here" state with the size and an OS-open button. Threshold lives in settings. |
| `.txt` / `.log` instead of `.md` | Render with monospace + per-line `detectDir`, no markdown parsing. Same modal chrome. |
| User clicks a mention while the reader is already open | Replace contents. No nested modals. |
| Mention is inside a fenced code block | NOT linkified. Code stays code. The remark plugin works on text nodes only — code blocks become `code` mdast nodes, naturally skipped. |
| Find-in-conversation is active | Reader doesn't interfere. Existing find-rehype keeps highlighting the underlying message text behind the modal. |

## 6. Detection logic

### 6.1 Strategy

A small custom remark plugin (`remarkLinkifyFilePaths`) registered alongside `remarkGfm`. The plugin walks `text` mdast nodes only, runs a regex, and splits matches out into `link` nodes with a `glyph://file/<encoded-path>` href. Because remark sees `code` and `inlineCode` as separate node types, fenced and inline code are naturally untouched.

Then we extend the existing `a` component override: if `href` starts with `glyph://file/`, intercept and route to `openMdReader(decoded)` instead of `openExternal(href)`. Inline code spans (where the user already wrote `` `path.md` ``) get their own treatment: the `code` component override checks if the content matches a path-and-supported-extension shape, and if so, wraps it in a button with the same handler. Visual style: existing code-span styling **plus** a subtle underline-on-hover, so the affordance is clear but the look stays disciplined (rule 16).

### 6.2 Regex shape

Targets paths ending in `.md`, `.txt`, `.log` (case-insensitive). Supports:

- POSIX: `_plans/2026-05-27-foo.md`, `./docs/readme.md`, `../notes/x.txt`
- Windows: `C:\Projects\claude terminal\_plans\foo.md` (escaped backslashes in chat are unlikely, raw OK)
- Home-relative: `~/notes/changelog.md`
- Bare filename: `README.md` (linkified, resolved against workspace cwd)

Avoids:

- Words ending in `.md` with no preceding path char (`version 1.md` mid-sentence — accept this false positive; it's still a valid filename and clicking will just show "not found")
- URLs (`http://x.com/foo.md` — these stay as URLs, handled by the existing `a` override)
- Paths inside fenced code blocks (naturally skipped because remark visits text nodes only)

Final regex will be reviewed during implementation against a test fixture of ~20 realistic chat snippets (Hebrew + English mixed).

### 6.3 Path resolution

Order of operations when the user clicks:

1. If path starts with `glyph://file/`, decode the trailing segment.
2. If absolute (`C:\`, `/`, `~`), expand `~` to OS home, otherwise use as-is.
3. If relative, resolve against the active session's `cwd`. If no active session, fall back to the project workspace root. If neither, show "no workspace" error state.
4. Normalize the path (strip duplicate separators, but **do not** collapse `..` — let the OS handle that; user trust model is the same as `read_file` everywhere else).
5. Invoke Tauri `read_file(absolute)`. Render.

## 7. Reader UI

### 7.1 Chrome

```
┌────────────────────────────────────────────────────────────┐
│  filename.md                            ⤓  📂  ✕  (icons)  │
│  /absolute/path/to/filename.md                             │
├────────────────────────────────────────────────────────────┤
│                                                            │
│   <rendered markdown, per-line RTL, max-width ~720px>      │
│                                                            │
│                                                            │
└────────────────────────────────────────────────────────────┘
```

- **Title row:** filename large (text-lg, semibold), full path muted small mono below. Middle-ellipsis on the filename if it exceeds ~50 chars, full path always truncates with `text-overflow: ellipsis`.
- **Actions** (icons with `title=` tooltips, keyboard-shortcut hints in the title):
  - _Open with OS default_ — invokes `open_with_default_app`
  - _Reveal in folder_ — new Tauri command, see §11 step 4
  - _Close_ — closes modal, returns focus to the original link
- **Divider** between header and body.
- **Body:** scrollable. Reading column max-width ~720px centered, padding generous (24px). For `.md`, render with ReactMarkdown reusing the existing component overrides from chat (so per-line `detectDir` is free). For `.txt`/`.log`, render as a single `<pre>` whose children are split per line and each line gets its own `dir`.
- **Footer:** none. The header carries everything; a footer just adds clutter.

### 7.2 States

- **Loading:** centered spinner + "Loading…" caption. Appears after 100ms (so fast reads don't flash).
- **Loaded:** content.
- **Error — not found / read failed:** card with title `Can't open this file`, body explaining what we tried, _Open with OS default_ fallback button (shown only if the path is syntactically valid; not shown if we couldn't even resolve it).
- **Error — too large:** title `File too large to preview here`, body shows the size and the limit (default 5 MB, configurable), _Open with OS default_ button.

### 7.3 Keyboard

- `Esc` — close
- `↑/↓` — scroll (default browser, no override needed)
- `PageUp/PageDown`, `Home/End` — scroll (same)
- Click outside the card — close
- When the modal opens, focus moves to the close button. When it closes, focus returns to the link that opened it (standard accessibility pattern, matches AttachmentLightbox).

### 7.4 Accessibility

`role="dialog"`, `aria-modal="true"`, `aria-labelledby` pointing at the filename heading. Focus trap inside the modal while open. Tested with the per-line RTL invariant for Hebrew screen-reader compatibility ([memory: israeli-accessibility-compliance is a thing — but this feature doesn't ship under IS 5568 since Glyph is a desktop app, not an Israeli public-facing website; still follow the principles]).

## 8. Settings audit (rule 15)

New group **inside the existing `chat` category** — no new top-level category. The `chat` category already governs "how the transcript renders", which is exactly the surface this feature touches.

Controls land in this order, grouped under a subheading "Markdown reader":

| Setting | Default | Why |
| --- | --- | --- |
| Linkify file mentions in chat | `on` | The whole point of the feature. Off = behave like today. |
| Also linkify in plain text (not just backticks) | `on` | Lets a user who finds plain-text autolinking noisy keep the safer backtick-only mode. |
| Linkified extensions | `.md, .txt, .log` | Comma-separated list. Users can add `.json`, `.yml`, etc. later if they want — but defaults stay focused per the locked-decisions question. |
| Reader font size | `medium` | small / medium / large. Maps to ~14 / 15 / 17px. |
| Reader reading column width | `medium` | narrow / medium / wide → 560 / 720 / 920 px max. |
| Reader max file size (MB) | `5` | Above this, reader refuses to render in-modal. |

All toggles persist via the existing settings store. The settings UI itself follows the patterns already in `SettingsView.tsx` ([SettingsView.tsx:858-873](../src/SettingsView.tsx#L858-L873) — conditional section pattern). i18n strings for both Hebrew and English added in [en.ts](../src/i18n/locales/en.ts) and [he.ts](../src/i18n/locales/he.ts).

**Intentionally not exposed:**

- Reader theme — follows the app theme. A separate reader theme would fragment the visual language for no real win.
- Code-block syntax highlighting toggle — always on, same as chat.
- Per-extension renderer override — overkill for a v1.

## 9. Observability (rule 14)

Every step logs with the `[md-reader …]` namespace. Mandatory log points:

| When | Log |
| --- | --- |
| Plugin detects a path in a text node | `console.info('[md-reader detect]', { path, ext, source: 'text'|'code' })` |
| User clicks a linkified mention | `console.info('[md-reader open]', { rawHref, where: 'assistant'|'user' })` |
| Path resolution | `console.info('[md-reader resolve]', { input, resolved, strategy: 'absolute'|'home'|'cwd'|'workspace-root' })` |
| Pre-read size check (Rust) | `log::info!("[md-reader stat] path={} size={}", path, size)` |
| Read invocation (frontend) | `console.info('[md-reader load]', { path })` |
| Read failure | `console.warn('[md-reader load-failed]', { path, error })` |
| Size refusal | `console.warn('[md-reader oversize]', { path, sizeBytes, limitBytes })` |
| Render complete | `console.info('[md-reader render]', { path, bytes, lines })` |
| Modal close | `console.info('[md-reader close]', { path, durationMs })` |

These are not nice-to-haves. They go in the very first commit, not retrofitted.

## 10. Security & safety (rule 13)

- **No raw HTML.** ReactMarkdown is configured without `rehype-raw`. `.md` containing `<script>` or `<iframe>` renders as escaped text. (This matches the existing chat renderer — no regression.)
- **No script execution in `.txt`/`.log`.** Rendered into `<pre>` via text content, never `innerHTML`.
- **`read_file` already exposed.** This feature reads files the user could already read by asking Claude. No new attack surface on the Tauri command side. We do add `stat_file` (a new command) to get size before reading, to protect against runaway memory on huge files.
- **Path traversal.** Not restricted. The trust model is: anything Claude can read, the user can also click to read. The reader does not write, delete, or execute.
- **Symlinks.** Followed (same behavior as `read_file`). Not a privilege escalation since the user can already issue a `cat` via Claude.
- **External `glyph://` href.** Only the `a` override interprets it. `openExternal` (the existing handler) will _not_ receive it because we intercept first.
- **`open_with_default_app`** — already exists, already used by AttachmentLightbox for non-media files. We are not introducing it new.
- **Logging.** Paths are logged, contents are NOT. (No PII concern for paths in dev console; contents could be sensitive.)

## 11. Implementation steps

Order matters — each step is independently shippable and self-contained.

1. **Consult Context7** for current `react-markdown` AST + `remark` plugin guidance. Lock the plugin shape (visitor on `text` nodes, splitting into `text + link + text`).
2. **Add `stat_file` Tauri command** in `src-tauri/src/lib.rs`. Returns size + isFile + exists. Mirrors `read_file`'s error shape. Registered in `tauri::generate_handler!`.
3. **Add `reveal_in_folder` Tauri command** if it doesn't already exist (a quick check needed first — `tauri-plugin-shell` may already cover this, in which case we just call it from the frontend without a new Rust command).
4. **Write `remarkLinkifyFilePaths`** as a new file `src/markdown/remarkLinkifyFilePaths.ts`. Pure function, exhaustive unit tests in `src/markdown/remarkLinkifyFilePaths.test.ts` (Vitest, ~20 fixtures covering Hebrew/English mixed, backticks, code blocks, URLs, edge cases).
5. **Extend the `code` component override** in [App.tsx:4255](../src/App.tsx#L4255) so an inline `code` whose text matches a path-and-extension shape becomes an interactive link styled as code.
6. **Extend the `a` component override** in [App.tsx:4343](../src/App.tsx#L4343) to intercept `glyph://file/` hrefs and dispatch to the reader instead of `openExternal`.
7. **Build `MarkdownReader` modal component** in `src/components/MarkdownReader.tsx`. Mirror the structure of [AttachmentLightbox.tsx](../src/components/AttachmentLightbox.tsx) — same modal scaffolding, same keyboard wiring, same focus trap. Reuse ReactMarkdown with the same component overrides as chat so per-line RTL is free.
8. **Wire reader state** at App level. Small store slice (or simple `useState` + context) holding `{ open: boolean, path: string | null }`. `openMdReader(path)` setter exported as a module function so the memoized markdown body can call it without taking a callback prop (preserves the selection-loss invariant in [App.tsx:4214-4218](../src/App.tsx#L4214-L4218)).
9. **Settings group.** Add the controls listed in §8 to the existing `chat` category in [SettingsView.tsx](../src/SettingsView.tsx). Default values picked above. Add i18n strings.
10. **Observability pass.** Add all the log points listed in §9 before considering any step "done".
11. **QA pass** (rule 6): Hebrew chat with mixed paths, English chat, both bubble types (user + assistant), backtick + plain text, fenced code blocks (must NOT linkify), missing files, huge files, binary files, symlinks, dark/light theme, both narrow and wide reading columns, Esc, backdrop click, focus return, screen reader narration of the reader title.

## 12. Alternatives considered and rejected

| Alternative | Why rejected |
| --- | --- |
| Pre-process markdown text with regex (string replace before ReactMarkdown sees it) | Fragile around fenced code blocks. Could replace path-like text inside ``` blocks. AST-level (remark plugin) is safer. |
| Side drawer instead of modal | User chose modal. Drawer also has a UX cost: with chat in RTL, "side" is ambiguous and tends to feel cramped on narrower windows. Modal is more universal. |
| New OS window | Heavier (Tauri window lifecycle, focus, state sync). Modal lands the value with a fraction of the surface area. |
| Use the existing `FileViewerModal` (CodeMirror) for `.md` | CodeMirror renders source, not rendered markdown. Yoav explicitly wants a clean reader, not a code editor view. CodeMirror is right for `.ts`/`.py`/etc. |
| Skip plain-text path detection, backticks only | User chose backticks + plain text. The slight false-positive risk from plain-text mode is acceptable since clicking a non-existent path just shows the "not found" state. |
| Hard-restrict the linkified extensions to `.md` only | User chose `.md + .txt + .log`. Adding `.txt` and `.log` doubles the value for log review and quick text reading at near-zero extra UI complexity. |

## 13. Cost (rule 8)

Zero. This feature uses only local filesystem reads via Tauri, no external services, no API calls. No pricing check needed.

## 14. Open questions for Yoav

1. **Reveal in folder vs. just "Open with OS default" in the header?** Both are cheap to add, both are useful. Recommendation: keep both, they cover different intents (read the file in another app vs. find the file on disk).
2. **Default for "linkify in plain text" — on or off?** I recommended `on` because it matches the "Backticks + plain text paths" answer to the detection question. Confirm.
3. **Should the user's own messages also linkify?** I assumed yes (symmetry with assistant messages). If you'd rather scope to assistant-only for the first cut, say so.
4. **Tool-result messages (e.g. when Claude reads a file and shows the path)** — should those mentions linkify too? Recommendation: yes, same renderer.

---

**Next step:** confirm the plan (or push back on any of §1–14). Once approved, I'll start with step 1 (Context7) and step 4 (the remark plugin + tests) — both are isolated, no UI yet, so easy to review.
