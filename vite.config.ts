import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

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

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
