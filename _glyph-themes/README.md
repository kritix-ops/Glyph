# glyph-themes

Community-contributed themes for [Glyph](https://github.com/yoavm7-code/glyph) — the Tauri + React desktop wrapper for Claude Code.

This repo hosts themes that don't ship in Glyph's built-in catalog. Pick one, install it, or contribute your own.

## Install a theme

**Fastest path — one click from this README.** Each theme below has a `glyph://theme/install?url=…` link that opens Glyph and prompts you to confirm before fetching. The browser asks once whether you want to open the link in Glyph; click yes and Glyph asks once more to confirm the URL before any network read happens (rule 13 — no drive-by installs).

**Manual path — paste a URL.** Open **Settings → Appearance → Theme**, click **Import from URL…**, and paste the raw GitHub link to the theme JSON (e.g. `https://raw.githubusercontent.com/<your-fork>/glyph-themes/main/themes/monokai.json`).

**File path — download then import.** Open the theme `.json` file in this repo, click **Raw**, save it to disk (e.g. `monokai.json`), then in Glyph go to **Settings → Appearance → Theme** and click **Import…**.

All three paths go through the same validation gauntlet: HTTPS-only fetch (for URL paths), 16 KiB file cap, schema version match, slug pattern, bundled-id collision check, slot allowlist, per-value deny-regex, and `CSS.supports` gate at apply time.

## Browse what's here

| Theme | Family | Appearance | Author |
| ----- | ------ | ---------- | ------ |
| [`monokai`](themes/monokai.json) | Monokai | dark | Wimer Hazenberg (palette), this repo (port) |
| [`one-dark`](themes/one-dark.json) | One Dark | dark | GitHub Atom (palette), this repo (port) |

The built-in Glyph catalog already ships:

- Glyph Light / Glyph Dark
- Catppuccin Latte / Catppuccin Mocha
- Nord, Dracula
- Solarized Light / Solarized Dark
- Tokyo Night Day / Tokyo Night
- Gruvbox Light / Gruvbox Dark
- Rosé Pine Dawn / Rosé Pine
- High Contrast (WCAG AAA)

If your favorite isn't bundled and isn't here, see [CONTRIBUTING.md](CONTRIBUTING.md) — every theme file in `themes/` started life as someone's Import… click.

## What a theme file looks like

```json
{
  "themeSchemaVersion": 1,
  "id": "monokai",
  "label": "Monokai",
  "appearance": "dark",
  "codeMirrorThemeKey": "vscode-dark",
  "palette": {
    "bg-0": "#272822",
    "fg-1": "#f8f8f2",
    "accent": "#a6e22e",
    "..." : "44 slots total — see CONTRIBUTING.md"
  }
}
```

Every theme is one self-contained JSON file. No build step, no extra files, no dependencies. Schema details: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

[MIT](LICENSE) on the theme files themselves. Individual palette designs may have upstream licensing — credit and link the upstream when porting one (e.g. Dracula is MIT, Catppuccin is MIT, Monokai's name is a trademark of Sublime HQ — see each theme's header comment for specifics).

## Status

Early. Most themes are still in [Glyph's bundled catalog](https://github.com/yoavm7-code/glyph/blob/main/src/themes/registry.ts). This repo is for community contributions that don't (yet) make the bundled cut — bring your favorite obscure palette.
