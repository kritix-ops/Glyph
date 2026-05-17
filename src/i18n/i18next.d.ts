// Type-safe i18next configuration.
//
// Extends `CustomTypeOptions` so `t('common.close')` autocompletes and
// produces a compile-time error if a key is missing or misspelled.
// The English file (en.ts) imports `HeResources` and is typed as the
// SAME shape, so missing keys in either language fail compilation —
// no silent fallthrough.

import 'i18next'
import type { HeResources } from './locales/he'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: HeResources
    // Keys are dot-separated nested paths. With this, t('settings.title')
    // and t('account.install.outdated.body') are both type-checked.
    returnNull: false
  }
}
