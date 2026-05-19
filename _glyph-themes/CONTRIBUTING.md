# Contributing a theme

Every file in `themes/` is one self-contained JSON file conforming to the [Glyph theme schema v1](https://github.com/yoavm7-code/glyph/blob/main/_plans/2026-05-19-theme-schema.json). Contributing a new theme is essentially:

1. Open Glyph → Settings → Appearance → Theme → **Customize…**.
2. Pick a starting palette from the **Start from…** dropdown.
3. Edit every slot until it feels right. Watch the contrast meters under the load-bearing pairs — aim for AA (≥ 4.5:1) on primary text/bg and code-fg/code-bg.
4. Click **Export…** to save the theme as a `.json` file.
5. Drop the file into `themes/` in this repo and open a PR.

## Schema in one screen

```json
{
  "themeSchemaVersion": 1,
  "id": "monokai",
  "label": "Monokai",
  "description": "Optional, ≤ 200 chars",
  "appearance": "dark",
  "codeMirrorThemeKey": "vscode-dark",
  "palette": {
    "bg-0": "#272822",
    "bg-1": "#1f1f1a",
    "bg-2": "#3e3d32",
    "bg-3": "#49483e",
    "fg-1": "#f8f8f2",
    "fg-2": "#cfcfc2",
    "fg-3": "#75715e",
    "border-1": "#3e3d32",
    "border-2": "#75715e",
    "accent": "#a6e22e",
    "accent-hover": "#f92672",
    "accent-fg": "#272822",
    "hover-overlay": "rgba(248, 248, 242, 0.06)",
    "focus-ring": "#a6e22e",
    "selection-bg": "#49483e",
    "selection-fg": "#f8f8f2",
    "scrim": "rgba(0, 0, 0, 0.6)",
    "success": "#a6e22e",
    "success-fg": "#272822",
    "warning": "#e6db74",
    "warning-fg": "#272822",
    "error": "#f92672",
    "error-fg": "#272822",
    "info": "#66d9ef",
    "info-fg": "#272822",
    "code-bg": "#272822",
    "code-fg": "#f8f8f2",
    "code-selection-bg": "#49483e",
    "code-cursor": "#f8f8f2",
    "code-gutter": "#75715e",
    "code-keyword": "#f92672",
    "code-string": "#e6db74",
    "code-comment": "#75715e",
    "code-function": "#a6e22e",
    "code-number": "#ae81ff",
    "code-inline-bg": "#3e3d32",
    "code-diff-add-bg": "rgba(166, 226, 46, 0.15)",
    "code-diff-remove-bg": "rgba(249, 38, 114, 0.15)",
    "chrome-titlebar-bg": "#1f1f1a",
    "chrome-tab-active-bg": "#272822",
    "chrome-tab-inactive-bg": "#1f1f1a",
    "chrome-status-bg": "#1f1f1a",
    "scrollbar-thumb": "#49483e",
    "scrollbar-thumb-hover": "#75715e"
  }
}
```

## Required fields

| Field | Type | Notes |
| ----- | ---- | ----- |
| `themeSchemaVersion` | `1` (number) | Bumped only on incompatible schema changes. Currently always `1`. |
| `id` | string | Slug pattern `^[a-z][a-z0-9-]{1,59}$`. Must not collide with any bundled theme id (Glyph rejects collisions on import). |
| `label` | string | 1–60 chars. Display name shown in the picker grid and `/theme` quick picker. |
| `description` | string | Optional, ≤ 200 chars. Not currently rendered in the bundled UI but reserved for future use. |
| `appearance` | `"light"` or `"dark"` | Drives the `.dark` class on `<html>`. Affects which CodeMirror fallback fires when no per-theme package matches. |
| `codeMirrorThemeKey` | enum | One of the keys listed below. Picks the syntax theme used in Glyph's file viewer. |
| `palette` | object | 44 required slots, exactly the keys in [`SLOT_KEYS`](https://github.com/yoavm7-code/glyph/blob/main/src/themes/registry.ts) of registry.ts. Reserved `terminal-ansi-0..15` slots are accepted but currently unused. |

## Allowed CodeMirror theme keys

```
vscode-light, vscode-dark,
dracula, nord,
catppuccin-latte, catppuccin-mocha,
tokyo-night-day, tokyo-night,
solarized-light, solarized-dark,
gruvbox-light, gruvbox-dark,
rose-pine-dawn, rose-pine
```

Pick the one whose syntax style is closest to your theme. Glyph maps unrecognized keys to `vscode-light` / `vscode-dark` per appearance.

## Value validation

Every slot value must be a CSS color literal accepted by `CSS.supports('color', value)`. Hex (`#rrggbb`, `#rrggbbaa`), `rgb()`, `rgba()`, `hsl()`, `hsla()`, and `oklch()` all work. Glyph rejects:

- `url(...)`, `@import`, `expression(...)` — CSS injection vectors
- `<`, `>`, `{`, `}`, `;`, `/*` — anything not in a color literal
- Values longer than 64 characters
- File size larger than 16 KiB

## Style guidelines

- **Be authentic to the upstream palette.** If you port Catppuccin Frappé, use the published hex values from [catppuccin.com/palette](https://catppuccin.com/palette). Don't approximate.
- **Pass WCAG AA on the primary text/bg pair.** 4.5:1 minimum on `fg-1` over `bg-0` and on `code-fg` over `code-bg`. Glyph's editor surfaces the live contrast ratio; aim above 4.5.
- **Pick an accent that isn't a neutral.** Saturated identity colors read as theme personality. Neutrals make the theme feel like a generic vscode skin.
- **Credit and link the upstream.** Add a top-of-file comment block naming the original designer + their license. Most popular palettes are MIT-licensed; some are not. Verify.

## What gets reviewed in a PR

- Schema validity (runs through `parseUserTheme` in Glyph)
- AA contrast on primary pairs
- No duplicate id
- License credit for derivative palettes
- Visual consistency: does the screenshot in the PR actually match what the JSON renders?

## Style guide for the file header

```jsonc
{
  // Monokai. Original palette by Wimer Hazenberg (1998). Distributed
  // under MIT via the Sublime HQ Monokai port. This is a port to the
  // Glyph theme schema; trademarks remain with their owners.
  "themeSchemaVersion": 1,
  ...
}
```

JSON doesn't allow comments per the standard, but Glyph's parser tolerates `// line comments` if you prefer them for credit. Pure-JSON contributors can put credit in a sibling `<id>.md` file in the same directory.
