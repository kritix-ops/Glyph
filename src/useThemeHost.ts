// C3 extraction (see _plans/2026-05-22-c3-app-tsx-extraction.md).
// Owns the four pieces of theme UX state that live above the
// settings layer:
//   - the /theme QuickPicker open flag (themePickerOpen)
//   - the user-themes hydrated catalog (userThemes)
//   - the in-app theme editor's open/closed state (themeEditorState)
//   - the glyph:// deep-link install-confirm pending payload
//     (pendingThemeInstall)
// Plus the resolved appearance ('light' | 'dark') of the active
// theme, refreshed by the effect that watches themeId + autoPair +
// OS prefers-color-scheme.
//
// The four file-operation callbacks (saveUserTheme, deleteUserTheme,
// importUserTheme, importUserThemeFromUrl) live here because they
// own the userThemes state and the only way to mutate it is through
// these flows.
//
// The hook depends on three things from App:
//   1. The current glyphSettings (read-only — the four file ops
//      need to know the active themeId/autoPair to re-apply after
//      a save/delete that touches the active theme).
//   2. settingsLoadedRef — the hydration effect re-applies the
//      theme after user themes load, gated on settings having
//      loaded first so it doesn't race the initial applyTheme.
//   3. updateGlyphSettingsRef — forward ref to the central settings
//      updater. saveUserTheme + importUserTheme call it to switch
//      to a freshly-saved theme; deleteUserTheme calls it to fall
//      back to the bundled default when the active theme is being
//      deleted.
//   4. applyTheme — the DOM-mutating theme application function,
//      passed in so this hook stays UI-state-only. Lives in App.tsx
//      because it pairs with parseHexToRGB / shiftLightness /
//      pickAccentFg / isSurfaceSlot / isTextSlot — moving those
//      together would balloon the C3 scope.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import type { GlyphSettings, ThemeAutoPair } from './App'
import {
  DEFAULT_THEME_AUTO_PAIR,
  FALLBACK_THEME_ID,
  findBundledTheme,
  findThemeInCatalog,
  parseUserTheme,
  serializeUserTheme,
  type ThemeMeta,
} from './themes/registry'

// Local copy of resolveThemeId — it lives in App.tsx (alongside
// applyTheme) so this hook just inlines the same trivial branch.
function resolveThemeId(
  themeId: string,
  autoPair: ThemeAutoPair | undefined
): string {
  if (!autoPair) return themeId
  if (
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  ) {
    return autoPair.dark
  }
  return autoPair.light
}

export type ApplyTheme = (
  themeId: string,
  autoPair: ThemeAutoPair | undefined,
  lightnessOffset: number,
  accentOverride: string | undefined,
  userThemes?: readonly ThemeMeta[]
) => void

export interface UseThemeHostParams {
  glyphSettings: GlyphSettings
  settingsLoadedRef: RefObject<boolean>
  updateGlyphSettingsRef: MutableRefObject<
    ((patch: Partial<GlyphSettings>) => void) | null
  >
  applyTheme: ApplyTheme
}

export interface ThemeHostState {
  themePickerOpen: boolean
  setThemePickerOpen: React.Dispatch<React.SetStateAction<boolean>>
  userThemes: ThemeMeta[]
  themeEditorState: { initialTheme: ThemeMeta | undefined } | null
  setThemeEditorState: React.Dispatch<
    React.SetStateAction<{ initialTheme: ThemeMeta | undefined } | null>
  >
  pendingThemeInstall: { fetchUrl: string; triggerUrl: string } | null
  setPendingThemeInstall: React.Dispatch<
    React.SetStateAction<{ fetchUrl: string; triggerUrl: string } | null>
  >
  resolvedTheme: 'light' | 'dark'
  saveUserTheme: (
    theme: ThemeMeta
  ) => Promise<{ ok: true } | { ok: false; reason: string }>
  deleteUserTheme: (slug: string) => Promise<void>
  importUserTheme: () => Promise<void>
  importUserThemeFromUrl: (rawUrl: string) => Promise<void>
}

export function useThemeHost(params: UseThemeHostParams): ThemeHostState {
  const { glyphSettings, settingsLoadedRef, updateGlyphSettingsRef, applyTheme } = params

  const [themePickerOpen, setThemePickerOpen] = useState(false)
  // Resolved appearance ('light'|'dark') of the currently active theme. Used
  // for the header sun/moon toggle and any other UI that needs a binary
  // light/dark fact regardless of which sibling theme is picked.
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => {
    const resolved = resolveThemeId(
      glyphSettings.themeId,
      glyphSettings.themeAutoPair
    )
    return findBundledTheme(resolved)?.appearance ?? 'light'
  })

  // PR2: user-defined themes loaded from app_local_data_dir/themes/ at mount.
  // The picker grid in SettingsView and the /theme QuickPicker read from
  // BUNDLED_THEMES PLUS this array so user themes appear alongside bundled.
  // Empty until the first hydration completes (lazy-user safe: the picker
  // just shows bundled).
  const [userThemes, setUserThemes] = useState<ThemeMeta[]>([])
  // Editor modal state. `null` = closed; otherwise carries the theme being
  // edited (undefined `initialTheme` = creating a new one from a fork of the
  // currently active theme).
  const [themeEditorState, setThemeEditorState] = useState<{
    initialTheme: ThemeMeta | undefined
  } | null>(null)
  // PR-polish: deep-link install confirmation state. Set by the
  // onOpenUrl handler when a glyph://theme/install?url=… arrives;
  // ThemeInstallConfirm reads it and renders the Glyph-styled confirm
  // modal. null = no install pending.
  const [pendingThemeInstall, setPendingThemeInstall] = useState<{
    fetchUrl: string
    triggerUrl: string
  } | null>(null)

  // Latest glyphSettings captured via ref so the file-op callbacks
  // (saveUserTheme / deleteUserTheme / importUserTheme*) don't have
  // to list every settings axis as a dep. They read .current at
  // call time, which is always the live value React just committed.
  const glyphSettingsRef = useRef(glyphSettings)
  useEffect(() => {
    glyphSettingsRef.current = glyphSettings
  })

  // PR2: hydrate user themes on mount. Each .json file in
  // app_local_data_dir/themes/ becomes a ThemeMeta in userThemes, available
  // in the picker grid + /theme QuickPicker alongside the bundled catalog.
  // Per-theme parse failures are logged + skipped (rule 14: namespaced),
  // not fatal - one bad file doesn't lock the user out of their others.
  // If the active themeId happens to be a user theme, applyTheme re-fires
  // here so the rendered output picks up the now-loaded palette (the
  // earlier settings-load applyTheme ran before userThemes was populated
  // and would have fallen through to FALLBACK_THEME_ID).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const slugs = await invoke<string[]>('glyph_list_user_themes')
        if (cancelled) return
        console.info('[glyph themes] hydrate start', { count: slugs.length })
        const loaded: ThemeMeta[] = []
        for (const slug of slugs) {
          try {
            const raw = await invoke<string>('glyph_load_user_theme', { slug })
            const parsed = parseUserTheme(raw)
            if (parsed.ok) {
              loaded.push(parsed.theme)
            } else {
              console.warn('[glyph themes] reject user theme', {
                slug,
                reason: parsed.reason,
              })
            }
          } catch (e) {
            console.warn('[glyph themes] load failed', { slug, error: e })
          }
        }
        if (cancelled) return
        setUserThemes(loaded)
        console.info('[glyph themes] hydrated', {
          loaded: loaded.length,
          skipped: slugs.length - loaded.length,
        })
        // Re-apply the theme if the active id is in the freshly-loaded
        // user catalog. settingsLoadedRef gates the first re-apply so
        // we don't fight the initial settings-load applyTheme.
        const current = glyphSettingsRef.current
        if (settingsLoadedRef.current && loaded.some((t) => t.id === current.themeId)) {
          console.info('[glyph themes] re-apply with user catalog', {
            themeId: current.themeId,
          })
          applyTheme(
            current.themeId,
            current.themeAutoPair,
            current.themeLightnessOffset,
            current.appearance?.accentColor,
            loaded
          )
        }
      } catch (e) {
        console.error('[glyph themes] hydrate failed:', e)
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // PR2: save a user theme to disk. Mirrors the validation gauntlet in
  // parseUserTheme (the editor's onSave passes us a fully-built ThemeMeta;
  // we serialize + invoke the Rust command + update local state).
  // Returns a promise the editor awaits so the modal can stay open while
  // we persist and surface failures inline.
  const saveUserTheme = useCallback(
    async (theme: ThemeMeta): Promise<{ ok: true } | { ok: false; reason: string }> => {
      try {
        const json = serializeUserTheme(theme)
        // Round-trip the JSON through the parser as a sanity check before
        // touching disk - catches anything the editor missed that would
        // make the saved file un-loadable on next launch.
        const parsed = parseUserTheme(json)
        if (!parsed.ok) {
          console.warn('[glyph themes] save aborted (parse round-trip failed)', {
            id: theme.id,
            reason: parsed.reason,
          })
          return { ok: false, reason: parsed.reason }
        }
        await invoke('glyph_save_user_theme', { slug: theme.id, json })
        setUserThemes((prev) => {
          const filtered = prev.filter((t) => t.id !== theme.id)
          return [...filtered, parsed.theme].sort((a, b) => a.id.localeCompare(b.id))
        })
        console.info('[glyph themes] saved', { id: theme.id })
        return { ok: true }
      } catch (e) {
        console.error('[glyph themes] save failed', e)
        return { ok: false, reason: String(e) }
      }
    },
    []
  )

  // PR2: delete a user theme. If the active themeId IS the one being
  // deleted, fall back to the default before removing - otherwise the
  // running app would render with a missing palette for one frame.
  const deleteUserTheme = useCallback(
    async (slug: string): Promise<void> => {
      try {
        if (glyphSettingsRef.current.themeId === slug) {
          console.info('[glyph themes] active theme deleted, falling back', {
            from: slug,
            to: FALLBACK_THEME_ID,
          })
          updateGlyphSettingsRef.current?.({
            themeId: FALLBACK_THEME_ID,
            themeAutoPair: { ...DEFAULT_THEME_AUTO_PAIR },
          })
        }
        await invoke('glyph_delete_user_theme', { slug })
        setUserThemes((prev) => prev.filter((t) => t.id !== slug))
        console.info('[glyph themes] deleted', { slug })
      } catch (e) {
        console.error('[glyph themes] delete failed', e)
      }
    },
    [updateGlyphSettingsRef]
  )

  // PR-polish: import a theme JSON file by URL (HTTPS only). Sibling
  // to importUserTheme below - same validation + save pipeline, just
  // with a fetch step in front instead of a file dialog. Security
  // gauntlet (rule 13):
  //   1. URL parse + https:// check (rejects http://, file://,
  //      javascript:, data: and every other scheme)
  //   2. fetch with Accept: application/json + cache:'no-store'
  //   3. Content-Length cap (16 KiB) before reading body if the
  //      server provides it
  //   4. Length cap on the read body (some servers don't send
  //      Content-Length)
  //   5. parseUserTheme - same schema gate as file import
  //   6. saveUserTheme - round-trip + Rust persistence
  // Failures throw and the caller's onClick handler surfaces them
  // via alert() (matches the existing import-from-file UX).
  const importUserThemeFromUrl = useCallback(
    async (rawUrl: string): Promise<void> => {
      let parsed: URL
      try {
        parsed = new URL(rawUrl.trim())
      } catch {
        throw new Error('Invalid URL')
      }
      if (parsed.protocol !== 'https:') {
        throw new Error(
          'Only https:// URLs are allowed. http://, file://, javascript:, data:, and other schemes are blocked.'
        )
      }
      console.info('[glyph themes] fetch theme URL', {
        host: parsed.host,
        path: parsed.pathname,
      })
      // QA finding (high): no timeout meant slow or hanging URLs left
      // the user staring at silence. AbortSignal.timeout(10s) caps the
      // pause; the throw surfaces as the "Import from URL failed: …"
      // alert path. 10s is generous enough for slow Github CDN edges
      // and short enough that a hung URL gets a clear failure.
      const response = await fetch(parsed.toString(), {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`)
      }
      const contentLengthHeader = response.headers.get('content-length')
      if (contentLengthHeader) {
        const declared = parseInt(contentLengthHeader, 10)
        if (Number.isFinite(declared) && declared > 16 * 1024) {
          throw new Error(
            `Theme file exceeds 16 KiB cap (server declared ${declared} bytes)`
          )
        }
      }
      const text = await response.text()
      if (text.length > 16 * 1024) {
        throw new Error(
          `Theme file exceeds 16 KiB cap (${text.length} bytes after read)`
        )
      }
      const parsedTheme = parseUserTheme(text)
      if (!parsedTheme.ok) {
        throw new Error(parsedTheme.reason)
      }
      const saveResult = await saveUserTheme(parsedTheme.theme)
      if (!saveResult.ok) {
        throw new Error(saveResult.reason)
      }
      updateGlyphSettingsRef.current?.({
        themeId: parsedTheme.theme.id,
        themeAutoPair: undefined,
      })
      console.info('[glyph themes] imported from URL', {
        url: parsed.toString(),
        slug: parsedTheme.theme.id,
      })
    },
    [saveUserTheme, updateGlyphSettingsRef]
  )

  // PR-polish: glyph:// custom URL handler. Registers a listener on
  // mount for OS-routed deep-link URLs (single-instance + plugin-deep-link
  // do the OS plumbing on the Rust side). Handles glyph://theme/install
  // ?url=… by:
  //   1. Parsing the URL with the WHATWG URL parser
  //   2. Confirming protocol is glyph: + action is theme/install
  //   3. Extracting the ?url= query param
  //   4. Showing a NATIVE CONFIRMATION DIALOG with the full target URL
  //      so drive-by clicks on glyph:// links in blog posts / Discord
  //      can't auto-fetch (rule 13 - explicit user consent required
  //      for any network read driven by an external URL)
  //   5. On confirm, piping through the existing importUserThemeFromUrl
  //      pipeline which already enforces HTTPS-only + 16 KiB cap +
  //      parseUserTheme + save
  //
  // The handler is set up once at mount and stays for the app lifetime.
  // The plugin's unlisten function is captured so a StrictMode double-
  // invoke doesn't leak listeners.
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let cancelled = false
    ;(async () => {
      try {
        const { onOpenUrl } = await import('@tauri-apps/plugin-deep-link')
        const unsub = await onOpenUrl((urls) => {
          if (cancelled) return
          for (const url of urls) {
            console.info('[glyph themes] deep-link received', { url })
            let parsed: URL
            try {
              parsed = new URL(url)
            } catch {
              console.warn('[glyph themes] deep-link malformed', { url })
              continue
            }
            if (parsed.protocol !== 'glyph:') {
              console.warn('[glyph themes] deep-link wrong protocol', {
                protocol: parsed.protocol,
              })
              continue
            }
            // glyph://theme/install -> host = 'theme', pathname = '/install'
            if (parsed.host !== 'theme' || parsed.pathname !== '/install') {
              console.warn('[glyph themes] deep-link unknown action', {
                host: parsed.host,
                pathname: parsed.pathname,
              })
              continue
            }
            const fetchUrl = parsed.searchParams.get('url')
            if (!fetchUrl) {
              console.warn('[glyph themes] deep-link missing url param', { url })
              alert(
                'Glyph theme install link is missing the ?url= parameter.'
              )
              continue
            }
            // QA finding (medium): validate the ?url= target IS HTTPS
            // before showing the confirm modal. Without this, a
            // glyph://theme/install?url=javascript:alert(1) link
            // surfaces the confirm modal with "Full URL:
            // javascript:alert(1)" and an empty origin - confusing UI
            // even though the downstream importUserThemeFromUrl would
            // block the network read. Better to reject at the boundary.
            let validatedFetchUrl: URL
            try {
              validatedFetchUrl = new URL(fetchUrl)
            } catch {
              console.warn('[glyph themes] deep-link target is not a URL', {
                fetchUrl,
              })
              alert(
                `Glyph theme install link's ?url= isn't a valid URL: ${fetchUrl}`
              )
              continue
            }
            if (validatedFetchUrl.protocol !== 'https:') {
              console.warn('[glyph themes] deep-link target is not https://', {
                fetchUrl,
                protocol: validatedFetchUrl.protocol,
              })
              alert(
                `Glyph only installs themes from https:// URLs. Got: ${validatedFetchUrl.protocol}`
              )
              continue
            }
            // Explicit user consent gate (rule 13). Setting state
            // pops the ThemeInstallConfirm modal which shows the origin
            // domain in large text, the full URL in monospace, the
            // triggering glyph:// URL as the "source", and an explicit
            // Install button. Esc / Enter / backdrop click all cancel;
            // Install requires an explicit click. Replaces the native
            // window.confirm() that the first cut used - jarring visual
            // surface + less context.
            console.info('[glyph themes] deep-link prompting user', {
              fetchUrl,
              triggerUrl: url,
            })
            setPendingThemeInstall({ fetchUrl, triggerUrl: url })
          }
        })
        if (cancelled) {
          // Mount was cancelled before we got the unsubscribe handle;
          // unsubscribe immediately to avoid a leaked listener.
          unsub()
        } else {
          unlisten = unsub
          console.info('[glyph themes] deep-link listener registered')
        }
      } catch (e) {
        // Deep-link plugin not available (older Tauri build, dev env
        // without registration, etc.). Logged but not fatal - the
        // Import from URL... button is still available as the manual
        // path so the user can still install themes.
        console.warn('[glyph themes] deep-link init failed', e)
      }
    })()
    return () => {
      cancelled = true
      if (unlisten) unlisten()
    }
    // The deep-link callback only touches setPendingThemeInstall (a
    // stable useState setter, exempt from exhaustive-deps); no other
    // closure capture means an empty dep array is honest.
  }, [])

  // PR3: import a theme JSON file from arbitrary disk via the Tauri open
  // dialog. Two-step pipeline:
  //   1. open dialog -> Rust reads (with 16 KiB cap) -> raw JSON string
  //   2. parseUserTheme validates schema + slot allowlist + per-value
  //      deny regex; on success the parsed ThemeMeta saves through the
  //      existing user-theme save flow so the new theme appears in the
  //      picker grid immediately and survives restart.
  // The whole flow logs at every step (rule 14) so a transcript shows
  // exactly which file was picked, whether it parsed, and which slot
  // failed if it didn't.
  const importUserTheme = useCallback(async (): Promise<void> => {
    try {
      const picked = await openFileDialog({
        title: 'Import theme',
        filters: [{ name: 'Glyph theme', extensions: ['json'] }],
        multiple: false,
      })
      // open() returns string | string[] | null depending on the multiple
      // flag. With multiple:false it's string | null; coerce defensively
      // because the type union is wider in the declaration.
      const path = typeof picked === 'string' ? picked : null
      if (!path) {
        console.info('[glyph themes] import cancelled by user')
        return
      }
      console.info('[glyph themes] import path picked', { path })
      const raw = await invoke<string>('glyph_import_user_theme', { path })
      const parsed = parseUserTheme(raw)
      if (!parsed.ok) {
        console.warn('[glyph themes] import rejected', { path, reason: parsed.reason })
        alert(`Couldn't import theme: ${parsed.reason}`)
        return
      }
      // Save via the existing user-theme save flow so the file lands in
      // app_local_data_dir/themes/<slug>.json and userThemes state picks
      // it up. The original picked path stays untouched.
      const result = await saveUserTheme(parsed.theme)
      if (!result.ok) {
        console.warn('[glyph themes] import save failed', {
          slug: parsed.theme.id,
          reason: result.reason,
        })
        alert(`Couldn't save imported theme: ${result.reason}`)
        return
      }
      console.info('[glyph themes] imported and saved', {
        path,
        slug: parsed.theme.id,
      })
      // Switch to the imported theme so the user immediately sees what
      // they just brought in. Matches the post-save behavior in the
      // editor's onSave handler.
      updateGlyphSettingsRef.current?.({
        themeId: parsed.theme.id,
        themeAutoPair: undefined,
      })
    } catch (e) {
      console.error('[glyph themes] import failed', e)
      alert(`Import failed: ${e}`)
    }
  }, [saveUserTheme, updateGlyphSettingsRef])

  // Reflect OS color-scheme changes when themeAutoPair is set. Re-applies
  // the theme through the full pipeline so the new sibling's palette
  // (different from `.dark` flipping alone) lands in one frame. No-op
  // when themeAutoPair is undefined - the user picked a specific theme
  // and OS pref is irrelevant.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    if (!glyphSettings.themeAutoPair) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      applyTheme(
        glyphSettings.themeId,
        glyphSettings.themeAutoPair,
        glyphSettings.themeLightnessOffset,
        glyphSettings.appearance?.accentColor,
        userThemes
      )
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [
    glyphSettings.themeId,
    glyphSettings.themeAutoPair,
    glyphSettings.themeLightnessOffset,
    glyphSettings.appearance?.accentColor,
    userThemes,
    applyTheme,
  ])

  // Mirror the resolved theme's appearance into local state so the header
  // toggle's icon re-renders both when the user changes themeId AND when
  // the OS pref flips while themeAutoPair is set. Kept separate from the
  // effect above so the DOM application (applyTheme) and the React state
  // mirror stay decoupled.
  useEffect(() => {
    const update = () => {
      const resolvedId = resolveThemeId(
        glyphSettings.themeId,
        glyphSettings.themeAutoPair
      )
      const next: 'light' | 'dark' =
        findThemeInCatalog(resolvedId, userThemes)?.appearance ?? 'light'
      setResolvedTheme((prev) => {
        if (prev !== next) {
          console.info('[glyph theme] resolved changed', {
            themeId: glyphSettings.themeId,
            autoPair: glyphSettings.themeAutoPair,
            resolvedId,
            appearance: next,
          })
        }
        return next
      })
    }
    update()
    if (
      glyphSettings.themeAutoPair &&
      typeof window !== 'undefined' &&
      window.matchMedia
    ) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
  }, [glyphSettings.themeId, glyphSettings.themeAutoPair, userThemes])

  return {
    themePickerOpen,
    setThemePickerOpen,
    userThemes,
    themeEditorState,
    setThemeEditorState,
    pendingThemeInstall,
    setPendingThemeInstall,
    resolvedTheme,
    saveUserTheme,
    deleteUserTheme,
    importUserTheme,
    importUserThemeFromUrl,
  }
}
