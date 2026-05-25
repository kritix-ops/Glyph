# Attachment preview — click to open

Date: 2026-05-26
Status: drafted, awaiting approval

## The ask

> "When I attach an image I want it to be clickable and open it as a
> preview like it does here in visual studio. Same for other files."

Currently attachment chips ([App.tsx:3276](src/App.tsx#L3276))
render a thumbnail (image/video) or icon, but have no `onClick`.
Yoav wants the VS Code lightbox feel for media, and a sensible
default for non-media.

## Decision (per Q1 alignment)

Inline modal for **images and videos**; non-media falls back to the
OS default app. Smallest scope that matches the VS Code reference
for the cases Yoav actually sees (pastes, screenshots, dragged
files). No new in-app viewer for code/text — that would be a second
plan if wanted later.

## Goals

- **Click an attached image / video** → opens a Glyph-native
  lightbox modal at full size, with Esc / click-outside / × button
  to close, arrow keys to nav if the message has multiple
  attachments.
- **Click any other attachment kind** (PDF, .txt, .json, .zip, …)
  → opens in the OS default app via Tauri's shell.
- Apply uniformly to **both** the pending-attachment row above
  the composer AND the attachment chips inside already-sent user
  bubbles.

## Out of scope

- In-app viewer for code/text files (CodeMirror panel) — rejected
  in Q1, can be a follow-up.
- Editing attachments from the lightbox (crop, annotate, etc.) —
  not asked for.
- Drag-out of the lightbox — keep the existing drag-out on the chip
  as-is.

## Approach

### Components

1. `src/components/AttachmentLightbox.tsx` — new component.
   - Renders a full-window modal: dimmed backdrop, centered media
     element, top-right × button, file metadata strip at the
     bottom (name, kind, dimensions for images), prev/next arrows
     if the message has more than one attachment of a previewable
     kind.
   - Image: `<img>` with `object-contain` and `max-h-[90vh]
     max-w-[90vw]`.
   - Video: `<video controls preload="metadata">` with the same
     sizing. No autoplay.
   - Keyboard: Esc closes; ←/→ navigates; Tab focuses the close
     button.
   - Click on backdrop closes; click on the media itself does
     nothing (so users can interact with video controls).
2. `src/App.tsx` — `AttachmentChip` gains an `onClick`-derived
   handler.
   - For `kind === 'image' | 'video'` with a `previewUrl` → open
     lightbox with this attachment + the sibling list (for nav).
   - For everything else → invoke a new Tauri command
     `open_path_external(path)`.
3. `src-tauri/src/lib.rs` — new Tauri command
   `open_path_external(path: String)` that calls
   `tauri_plugin_opener::open_path` (already a dep:
   `@tauri-apps/plugin-opener` on the JS side). Validates the path
   sits inside the per-session app-local-data attachments dir
   before opening; refuses otherwise so a stray click can't open
   `C:\Windows\System32`.

### State & wiring

- Lightbox state lives at the App level: `{ open: false, message:
  null, attachmentIndex: 0 }`. Single instance per window.
- `AttachmentChip` receives an `onOpen` callback prop (memoized at
  the App level so it doesn't churn the bubble memo — selection
  contract from yesterday).
- Per-message attachment list is the source for the nav arrows;
  only image/video entries are navigable, others are skipped.

### UX (per rule 16)

- Cursor on the chip becomes `cursor-pointer` (currently it's the
  default). Hover bumps the border slightly. The chip stays as it
  looks today otherwise.
- Lightbox uses the existing theme tokens (no new colors). Backdrop
  `bg-black/80`. Close button mirrors the existing modal close
  buttons in Glyph.
- The × button has `aria-label`, the modal has `role="dialog"`
  `aria-modal="true"` and traps focus while open (per IS 5568 / rule 16).
- On RTL: prev/next arrows swap (← goes "forward", → goes "back")
  per Glyph's existing RTL conventions.
- Empty / error states: if `previewUrl` fails to load, fall back
  inside the lightbox to a "Couldn't preview — open externally"
  button rather than a broken image icon.

## Security

- The `open_path_external` Tauri command **only** opens paths
  inside the per-session attachments directory under Glyph's
  app-local-data (per memory `feedback_attachment_architecture`).
  Reject anything else with `Err("path outside attachment scope")`.
- No shell escape: `tauri_plugin_opener::open_path` hands the path
  to the OS shell directly, no string interpolation.
- Lightbox renders `previewUrl` as-is — these are already
  `convertFileSrc`-wrapped local paths Glyph trusts.

## Observability (per rule 14)

- `[glyph attachment click]` — `{ uid, kind, path }`
- `[glyph attachment lightbox open]` — `{ messageId, index, kind }`
- `[glyph attachment lightbox close]` — `{ reason: 'esc' | 'backdrop' | 'button' | 'route-change' }`
- `[glyph attachment lightbox nav]` — `{ from, to }`
- `[glyph attachment external open]` — `{ path, kind, ok: boolean, error? }`

Rust side mirrors with `log::info!` lines tagged `[attachment]`.

## Settings (per rule 15)

One new group in `chat`:

```
chat:
  attachments:
    onClick: 'lightbox-or-external' | 'always-external' | 'disabled'
        # default 'lightbox-or-external'. 'disabled' restores today's
        # no-click behavior for users who don't want the affordance.
```

That's the only knob worth exposing in v1. No need for separate
"images on/off" toggles — the click-action is the meaningful
choice. Settings panel: Chat → Attachments → "When I click an
attachment".

## QA pass (per rule 6)

Golden path:
- Click image in pending row → lightbox opens with that image
- Click image in already-sent user bubble → lightbox opens
- Esc / × / backdrop / arrow keys all behave
- Click .txt → opens in default text editor
- Click .pdf → opens in OS default

Edge cases:
- Multiple attachments in one message: arrows step through
  image+video only, skipping non-media
- previewUrl missing/broken → fallback "Open externally" button
- Path outside app-local attachments → Rust rejects, UI shows toast
- Very tall / very wide images → bounded by 90vh / 90vw with
  object-contain
- Video with no controls support → still bounded, OS will play if
  the user clicks
- RTL: arrow direction visually flipped, semantics preserved
- Lightbox open + user navigates tabs → close, log
  `reason: 'route-change'`

## Open questions

1. Should the lightbox support pinch-zoom / scroll-zoom for images?
   v1 says **no** — bounded fit is good enough for the screenshot
   use case. Add later if asked.
2. Should clicking an attachment in a NON-active tab focus that
   tab first? **Yes** — open the lightbox after the tab activation
   completes. Edge case but Yoav has many tabs (memory).
