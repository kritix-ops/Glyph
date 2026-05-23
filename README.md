# Glyph

A Hebrew-first desktop companion for [Claude Code](https://docs.anthropic.com/en/docs/claude-code).

Glyph wraps Anthropic's `claude` CLI in a native desktop UI that handles RTL Hebrew correctly, supports image paste and file upload, persists sessions across restarts, and gives you a real file tree with drag-and-drop, undo/redo, multi-select, and a syntax-highlighted viewer/editor.

This is an unofficial third-party client. It is not affiliated with, endorsed by, or sponsored by Anthropic. You bring your own `claude` install and your own API access; Glyph does not redistribute the CLI and does not store your credentials.

## Status

v0.1, Windows-only, unsigned. macOS and Linux builds are planned for v0.2.

## Requirements

- Windows 10 or 11
- Anthropic's `claude` CLI on your PATH. Install via `npm install -g @anthropic-ai/claude-code` and sign in with `claude login` before running Glyph.
- An active Anthropic API key or Claude.ai subscription that the CLI can authenticate against.

For building from source, you additionally need:
- Node.js 20 or later
- Rust (stable, 1.77.2 or later)
- The Tauri prerequisites for Windows (Microsoft Edge WebView2, MSVC build tools): https://v2.tauri.app/start/prerequisites/

## Install

1. Download the latest `Glyph_x.y.z_x64_en-US.msi` (or the NSIS `.exe`) from the [Releases](../../releases) page.
2. Run the installer.

### SmartScreen warning

v0.1 ships unsigned. On first run, Windows SmartScreen will say "Windows protected your PC". Click **More info**, then **Run anyway**. Code signing is planned for v0.2.

## What it does

- **Multi-session tabs.** Each tab is an independent `claude` conversation, with its own model, permission mode, and effort level.
- **Hebrew-first RTL.** Mixed Hebrew and Latin text renders correctly per-line. Punctuation lands where you expect.
- **Image paste.** Paste any image directly into the composer. It becomes a chip; on send, `claude` reads it via a per-app attachments directory (so your workspace stays clean).
- **File upload.** Click the 📎 button or drag files onto the composer. Same path as image paste.
- **Drag from file tree.** Drag any file or folder from the sidebar into the composer to insert its `@path`. Drag multiple selected items to insert all of them.
- **Session persistence.** Tabs and history survive restarts via a JSON snapshot in your app-local data directory.
- **Session management.** Open, switch, rename, and close sessions. Resume by ID; existing chats reload with their full transcript.
- **File tree sidebar.** Browse the chosen workspace. Click a file to open it in a syntax-highlighted viewer; double-click to insert its `@path` into the composer. Right-click for full file ops (new, rename, duplicate, delete to trash, copy, paste, move into folder). Multi-select via Ctrl/Shift-click or rubber-band. Undo and redo for all file ops.
- **Permission picker.** All five Claude Code modes (Ask before edits, Edit automatically, Plan, Auto, Bypass) per tab. Bypass requires typed confirmation and never persists across restarts.
- **Status bar.** Workspace, current model, token usage, total cost, and streaming state at a glance. Click the workspace name to switch folders.
- **Stop and queue.** Cancel a running response. Queue a follow-up while one is streaming. "Interrupt and send" replaces the active response with the new prompt.

## Workspace

On first run, Glyph opens in whatever directory the app was launched from. Click the workspace name in the status bar (top left) to switch to any other folder. Your choice persists across restarts.

`claude` is invoked with your chosen workspace as its working directory, plus a per-app attachments directory granted via `--add-dir` so pasted images and uploaded files are readable without per-file permission prompts.

## Building from source

```powershell
git clone https://github.com/kritix-ops/glyph.git
cd glyph
npm install
npm run tauri dev      # dev with HMR
npm run tauri build    # release build, MSI + NSIS in src-tauri/target/release/bundle/
```

The release artifacts land in `src-tauri/target/release/bundle/msi/` and `src-tauri/target/release/bundle/nsis/`.

## Performance

Glyph aims to feel instant on cold launch. The window is born with `visible: false`; Rust spawns a tiny 320×320 splash within ~100ms while the React bundle parses; Rust resolves the user's theme from `glyph-settings.json` and injects it into the WebView before any module JS runs, so the first painted frame is already in the right colors and direction.

How it's organized end-to-end is documented in [CONTRIBUTING.md → The boot path](CONTRIBUTING.md#the-boot-path) and in [_plans/2026-05-22-startup-performance.md](_plans/2026-05-22-startup-performance.md). The six phases dropped the eager JavaScript bundle from ~2.1 MB minified to ~1.07 MB (about half) by lazy-loading the CodeMirror file viewer and the xterm.js transient PTY — they only fetch their chunks when you actually open a file or run a /login.

You can inspect the live waterfall on your own machine: **Settings → Developer → toggle "Show startup timeline" on → click "Show timeline"**. The modal lists every `glyph:*` `performance.mark()` from `glyph:process-start` through `glyph:interactive` with absolute times and per-phase deltas, plus a "Copy text" button for paste-into-a-bug-report.

## Privacy and security

- **Credentials.** Glyph never reads, stores, or logs your Anthropic credentials. The `claude` CLI handles auth on its own; Glyph only spawns the binary.
- **Telemetry.** None. Glyph makes no network calls of its own.
- **Attachments.** Pasted images and uploaded files are copied into your app-local data directory under `attachments/`. They never go to system temp and are never uploaded by Glyph itself; `claude` reads them locally via `--add-dir`.
- **Bypass permission mode.** Disabled by default. Requires typing `ENABLE BYPASS` to turn on. A red banner is visible while it is active. The mode does not survive an app restart.

## License

Apache License 2.0. See [LICENSE](LICENSE).

## Acknowledgements

Glyph works with Anthropic's coding agent SDK and CLI. All Claude trademarks and brand assets belong to Anthropic. Glyph itself is an independent project.
