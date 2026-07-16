// Module-level dispatcher for the in-app markdown reader.
//
// Why a singleton instead of a React context: the markdown body in
// App.tsx is heavily memoized and the contract (line ~4214) forbids
// adding callback / interaction props or context subscriptions, because
// re-renders of the markdown DOM collapse text selection. The `a` and
// `code` component overrides therefore call `openMdReader(path)`
// directly — a stable module-level function that delegates to whatever
// dispatcher is currently registered.
//
// The registration call happens once per provider mount + once per
// change in workspace cwd or reader settings via a useEffect in App.tsx
// (`setMdReaderDispatch(fn)`). When the provider unmounts (e.g. during
// hot reload), the dispatcher is cleared so subsequent calls fall back
// to a console warning instead of opening a stale modal.
//
// Plan: _plans/2026-05-27-md-reader-overlay.md.

export type MdReaderSource = 'plain' | 'code'

export type MdReaderDispatch = (
  rawPath: string,
  source: MdReaderSource,
) => void

let current: MdReaderDispatch | null = null

export function setMdReaderDispatch(fn: MdReaderDispatch | null): void {
  current = fn
}

export function openMdReader(rawPath: string, source: MdReaderSource): void {
  if (current) {
    current(rawPath, source)
    return
  }
  // Defensive: if a click somehow arrives before the provider has
  // mounted (e.g. during a fast hot reload), log instead of throwing.
  // The user just sees nothing happen — annoying but not broken.
  console.warn('[md-reader open] no dispatcher registered', {
    rawPath,
    source,
  })
}
