import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// Manual-chunk splitting groups for the heavy editor + terminal deps.
// Each entry is a (case-insensitive) substring matcher against the
// module id. Vite/Rolldown's manualChunks runs as a function that
// receives the module id and returns the chunk name.
const CHUNK_GROUPS: Array<{ name: string; matchers: string[] }> = [
  {
    name: 'codemirror',
    matchers: [
      '@uiw/react-codemirror',
      '@uiw/codemirror-theme-vscode',
      '@codemirror/',
      '@lezer/',
    ],
  },
  {
    name: 'terminal',
    matchers: ['@xterm/', 'tauri-pty'],
  },
  {
    name: 'markdown',
    matchers: ['react-markdown', 'remark-gfm', 'mdast-', 'micromark', 'unist-'],
  },
]

// Phase 2 startup-perf (_plans/2026-05-22-startup-performance.md):
// CSP hash guard. Validates that the SHA-256 of the inline boot script
// in index.html matches a 'sha256-<base64>' value declared in
// tauri.conf.json's script-src CSP. Fails the build with an actionable
// message if it drifts.
//
// Why this exists: the inline script in index.html runs BEFORE module
// JS and applies the user's cached theme tokens so the first painted
// frame matches their theme. WebView2 enforces CSP — if the hash
// drifts (someone tweaked the script and forgot the CSP), the script
// is silently rejected, the FOUC flash returns, and nobody notices
// until a user reports "the boot flickers." This guard catches drift
// at build time with a clear "paste this hash into tauri.conf.json"
// message, so the failure is loud and fixable in seconds.
//
// Read-only: the plugin never mutates tauri.conf.json. Manual paste is
// the security checkpoint — every script change goes through an
// auditable hash update in the PR diff.
function cspHashGuard(): Plugin {
  return {
    name: 'glyph-csp-hash-guard',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html: string) {
        // Strip HTML comments so script-tag-shaped text inside them
        // isn't mistaken for a real <script> element.
        const stripped = html.replace(/<!--[\s\S]*?-->/g, '')
        const matches = [
          ...stripped.matchAll(
            /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g
          ),
        ]
        if (matches.length !== 1) {
          this.error(
            `glyph-csp-hash-guard: expected exactly 1 inline <script> in ` +
              `index.html, found ${matches.length}. Phase 2 of ` +
              `_plans/2026-05-22-startup-performance.md owns the only ` +
              `inline script — if another is intentionally added, update ` +
              `this plugin and tauri.conf.json to handle multiple hashes.`
          )
        }
        const content = matches[0][1]
        const computed = crypto
          .createHash('sha256')
          .update(content, 'utf8')
          .digest('base64')

        const cspPath = path.resolve('src-tauri', 'tauri.conf.json')
        let cspJson: { app?: { security?: { csp?: string } } }
        try {
          cspJson = JSON.parse(fs.readFileSync(cspPath, 'utf8'))
        } catch (e) {
          this.error(
            `glyph-csp-hash-guard: could not read ${cspPath}: ${
              e instanceof Error ? e.message : String(e)
            }`
          )
        }
        const csp = cspJson?.app?.security?.csp ?? ''
        const declared = new Set(
          [...csp.matchAll(/'sha256-([A-Za-z0-9+/=]+)'/g)].map((m) => m[1])
        )
        if (!declared.has(computed)) {
          const declaredFmt = declared.size
            ? [...declared].map((d) => `'sha256-${d}'`).join(', ')
            : '(none)'
          this.error(
            `glyph-csp-hash-guard: inline boot script SHA-256 drift.\n` +
              `  Computed: 'sha256-${computed}'\n` +
              `  CSP has:  ${declaredFmt}\n\n` +
              `If the inline script in index.html changed intentionally, update\n` +
              `src-tauri/tauri.conf.json's app.security.csp script-src to include:\n` +
              `  'sha256-${computed}'`
          )
        }
        // Match found — return undefined to leave the HTML unchanged.
        return undefined
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), cspHashGuard()],
  build: {
    // Split heavy deps into their own chunks. Still loaded eagerly today
    // (the modals using them are inline in App.tsx, not React.lazy'd)
    // but isolating them improves parallel parse on first load, browser
    // cache effectiveness (changes to App code don't invalidate these
    // chunks), and silences the 1.6MB bundle warning. Switching to true
    // load-on-demand would require extracting FileViewerModal and
    // TransientPtyModal into separate files plus Suspense wrappers —
    // deferred until needed.
    rolldownOptions: {
      output: {
        manualChunks: (id: string) => {
          for (const group of CHUNK_GROUPS) {
            if (group.matchers.some((m) => id.includes(m))) {
              return group.name
            }
          }
          return undefined
        },
      },
    },
  },
})
