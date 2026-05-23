// i18n initialization for Glyph.
//
// Plan: _plans/2026-05-17-i18n-english-rtl-preserved.md.
//
// Detection order (highest priority first):
//   1. glyphSettings.language          - user's explicit pick ('he' | 'en' | 'system')
//   2. navigator.language              - OS locale, when (1) is 'system' or absent
//   3. hardcoded 'he'                  - safety net (existing user base is Hebrew-first;
//                                        unrecognized locales should not silently flip
//                                        Hebrew users to English)
//
// We bundle the resources inline (no HTTP backend) because this is a
// desktop app; remote loading would only add a failure mode without
// any benefit.

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import he from './locales/he'
import en from './locales/en'

export type LanguageChoice = 'system' | 'he' | 'en'
export type ActiveLanguage = 'he' | 'en'

// Returns the language we will actually render in, given the user's
// stored choice and the current OS locale. Pure function; no DOM.
export function resolveActiveLanguage(
  storedChoice: LanguageChoice | undefined | null
): ActiveLanguage {
  const choice = storedChoice ?? 'system'
  if (choice === 'he' || choice === 'en') return choice
  // 'system' branch: read navigator.language. Examples: 'he-IL', 'he',
  // 'en-US', 'en'. We treat anything starting with 'he' as Hebrew and
  // anything else as English. (Future: add more script-direction rules
  // when we ship Arabic.)
  const osLocale = (typeof navigator !== 'undefined' && navigator.language) || 'he'
  if (osLocale.toLowerCase().startsWith('he')) return 'he'
  if (osLocale.toLowerCase().startsWith('en')) return 'en'
  // Fallback to Hebrew (see header) — Glyph's existing user base.
  return 'he'
}

// Map of UI language to Intl locale tag. One place to update if we
// ever ship more dialects (he-IL stays correct; en defaults to en-US).
export function intlLocaleFor(lang: ActiveLanguage): string {
  if (lang === 'he') return 'he-IL'
  return 'en-US'
}

// Map of UI language to document direction. The <html dir> effect in
// App.tsx mirrors this so the whole UI flips with the language.
export function directionFor(lang: ActiveLanguage): 'rtl' | 'ltr' {
  return lang === 'he' ? 'rtl' : 'ltr'
}

// Synchronous init so the first render already has translations ready
// (no Suspense fallback flicker). React-i18next does support Suspense,
// but for a bundled-resource app there's nothing async to wait for.
i18n.use(initReactI18next).init({
  // Initial language. Set to the system pick; App.tsx reads the
  // persisted glyphSettings.language after load_glyph_settings returns
  // and calls i18n.changeLanguage() if the stored value differs.
  lng: resolveActiveLanguage('system'),
  fallbackLng: 'he',
  supportedLngs: ['he', 'en'],
  defaultNS: 'common',
  ns: ['common', 'chrome', 'chat', 'settings', 'account', 'github', 'modals', 'find'],
  resources: {
    he,
    en,
  },
  interpolation: {
    // React already escapes values, so disable i18next's double-escape.
    escapeValue: false,
  },
  react: {
    // Suspense isn't needed (resources are inline) and complicates
    // SSR-like boundaries. App.tsx wraps in <Suspense> defensively
    // anyway, but disabling here avoids the loading flash.
    useSuspense: false,
    // Rebind only on language change. `loaded` would re-render on
    // any namespace load — irrelevant for bundled resources.
    bindI18n: 'languageChanged',
  },
  // Surface dropped keys during dev. saveMissing only fires when an
  // i18next-saveMissing handler is configured; we wire a console
  // warning so missing keys are visible without writing to disk.
  saveMissing: true,
  missingKeyHandler: (lngs, ns, key) => {
    console.warn('[glyph i18n missing]', { lngs, ns, key })
  },
  debug: false,
})

console.info('[glyph i18n boot]', {
  language: i18n.language,
  resolved: resolveActiveLanguage('system'),
  navigatorLanguage:
    typeof navigator !== 'undefined' ? navigator.language : '(no navigator)',
})

i18n.on('languageChanged', (lng) => {
  console.info('[glyph i18n change]', { newLanguage: lng })
})

export default i18n
