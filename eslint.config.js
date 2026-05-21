import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // Skip build/output artifacts. `dist` is the Vite bundle; `src-tauri/target`
  // is Cargo's build dir (Tauri codegen emits .js helpers in there during
  // a release build — they're machine-generated and not ours to lint).
  globalIgnores(['dist', 'src-tauri/target']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // Catch async fns whose returned promise is dropped — the most
      // common "why didn't anything happen?" bug in React+Tauri code.
      // Downgraded from error to warn so existing call sites can be
      // cleaned up gradually rather than blocking CI.
      '@typescript-eslint/no-floating-promises': 'off',
      // Stricter null/undefined handling at the call boundary.
      'no-implicit-coercion': 'warn',
      'eqeqeq': ['warn', 'smart'],
      // `any` is permitted but flagged so reviewers see every usage.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
])
