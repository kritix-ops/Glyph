# Composer drag-resize handle

**Date:** 2026-05-27
**Status:** In progress
**Trigger:** Yoav reported the composer textarea is "way too small" and asked for an option to resize it.

## Goal

Let the user drag-resize the composer textarea, with the chosen height persisting across sessions.

## Chosen approach (from AskUserQuestion 2026-05-27)

Custom drag handle on top of the composer + persist to settings. Rejected: native textarea `resize-y` (ugly browser grip, no persistence) and auto-grow-to-content (loses explicit control the user asked for).

## Changes

1. **Raise the existing `composerMinHeight` clamp ceiling** from 200px → 600px so the dragged value can persist meaningfully.
   - [src/App.tsx](src/App.tsx) — `applyLayout` clamp call.
   - [src/SettingsView.tsx](src/SettingsView.tsx) — `NumberStepper` `max` prop.

2. **Remove `max-h-40` on the composer textarea** so the user-set height is the actual visible height. Cap with `max-h-[70vh]` so a giant paste can't eat the whole window.
   - [src/App.tsx:14684](src/App.tsx#L14684).

3. **Add a drag handle strip above the textarea** inside the composer wrapper:
   - 8px tall, centered grip indicator, `cursor: ns-resize`.
   - `pointerdown` → capture start Y + start height, `setPointerCapture`.
   - `pointermove` → update local `dragHeight` (live inline `minHeight` on textarea), clamped [36, 600].
   - `pointerup` → commit final value via new `onLayoutChange` prop, release capture.
   - Localized aria-label.

4. **Wire `onLayoutChange` prop through Composer** so the height commit goes back into glyphSettings.layout.composerMinHeight. Same pattern as the existing `onComposerSettingsChange`.

5. **Update settings hint** to mention the drag handle and the new range. [src/i18n/locales/en.ts](src/i18n/locales/en.ts) + [src/i18n/locales/he.ts](src/i18n/locales/he.ts).

## Observability (rule 14)

- `[glyph composer-resize] drag start` with `{ startHeight }`.
- `[glyph composer-resize] drag commit` with `{ from, to }`.

## Settings audit (rule 15)

Already a setting (`Layout & density → Composer height`). No new settings needed; we just raise the ceiling and update the hint to mention the drag handle.

## Out of scope

- Horizontal resize.
- Per-session height (one global setting is enough).
- Auto-grow-to-content (rejected by user).
