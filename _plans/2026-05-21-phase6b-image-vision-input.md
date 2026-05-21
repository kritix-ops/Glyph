# Phase 6b — Image vision input

**Date:** 2026-05-21
**Parent plan:** [2026-05-20-claude-harness-coverage-infrastructure.md](2026-05-20-claude-harness-coverage-infrastructure.md)
**Status:** Draft, not started. Items #1–6 of the v0.2 roadmap shipped 2026-05-21 (compaction divider, api_retry banner, hook events, manual changelog, subagent badge, partial-messages toggle). #7 (this) deferred from the same session because it's a meaningful refactor of the prompt wire format.

---

## Goal

Send images attached to a prompt as **inline base64 content blocks** in claude's stream-json input, instead of the current `@<path>` reference that forces claude to `Read` the file. Native vision input gives the model direct access to pixels — required for screenshots, design feedback, OCR-as-a-side-effect, etc.

## Current state

- Glyph already saves pasted/dropped images to `<app-local-data>/glyph/attachments/`.
- The current prompt path appends `@<path>` to the prompt string.
- Claude can `Read` the file (text path).
- No native vision wire — image data never reaches claude as pixels.

The stream-json input wire shape from `--input-format stream-json` is already structured:

```json
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]},"parent_tool_use_id":null}
```

Adding vision means extending `content[]` with image blocks:

```json
{"type":"image","source":{"type":"base64","media_type":"image/png","data":"<base64>"}}
```

Send order in `content[]`: text first, then images, per Anthropic's content-block convention.

## Non-goals

- **No drag-and-drop UI redesign.** Existing paste/drop pipeline keeps writing to disk; we just *also* send the bytes inline.
- **No streaming images.** Send the full encoded base64 in one stdin write.
- **No model gating.** If the active model doesn't support vision, claude will error and we surface that as a notice. Glyph doesn't keep a model-capability table.

## Constraints

- Anthropic per-image cap: 5 MB after base64 (≈3.75 MB raw). Glyph enforces 5 MB raw on the Rust side and surfaces a clear notice when exceeded.
- Per-message image count cap: 20 (Anthropic limit). Glyph enforces 8 (defensive) and warns if a single prompt would exceed.
- Supported MIME types: image/jpeg, image/png, image/gif, image/webp. Anything else → fall back to the existing `@<path>` text reference.

## Architecture

### Setting

`harness.imageVision.enabled` — default **on** (this is a feature improvement, not opt-in noise). When off, the old `@<path>` behavior keeps running.

### Rust — `start_session` and `send_user_message`

1. `start_session` gains an optional `image_paths: Vec<String>` parameter (alongside the existing `added_dirs`). Each path is resolved against the attachments dir, encoded base64, MIME-detected.
2. The initial-prompt envelope's `content` array gets a text block plus N image blocks.
3. `send_user_message` (the existing helper that posts subsequent user turns mid-session) gains the same parameter.
4. New helper `encode_image_for_vision(path) -> Result<(base64_data, mime), String>`:
   - Reads file (capped at 5 MB).
   - Sniffs MIME from extension; rejects anything outside the supported set.
   - Returns the base64 + media_type for the content block.
5. New invoke command for testing: `glyph_preview_image_block(path)` — returns the resolved `{media_type, base64_bytes}` so the frontend can preview the encoded shape without spawning a turn.

### Frontend — composer + send path

1. Attachment chip rendering already shows pasted images. Add a small "vision" badge when `harness.imageVision.enabled` is true so the user knows the image will be sent inline (vs. `@<path>` text-ref).
2. `fireSend` (the path that calls `start_session` / queued sends): when vision is on, partition attachments into images (vision-eligible) and non-images (current `@<path>` path). Pass the image array via the new `image_paths` argument.
3. Notice on rejection: if the Rust side rejects a file (oversize / wrong MIME), surface as a notice with the file name and reason.

### Settings → Claude Coverage

New toggle: "Send images as vision input (Claude 3+)". Default on. Hint copy explains the tradeoff (more tokens consumed per image vs. true visual reasoning).

## Phase-by-phase

### Step 1 — Rust encoder + helper command (~45 min)

1. Add `encode_image_for_vision` in a new `vision.rs` module (or inline in lib.rs).
2. Unit tests: encode a small fixture PNG; reject 6 MB blob; reject `.txt`; correct MIME for each supported extension.
3. Add `glyph_preview_image_block` Tauri command for frontend sanity testing.

**Exit:** `cargo test --lib vision::` passes. Frontend can invoke and inspect the result.

### Step 2 — Thread image_paths through start_session + writer (~30 min)

1. Add `image_paths: Option<Vec<String>>` param to `start_session` and `send_user_message`.
2. Modify the initial-prompt envelope to include image content blocks when paths present and vision is on.
3. Logging: `[vision wire] images=N bytes=B` per turn so the user can see token impact.

**Exit:** Sending a prompt with one image attached produces a stream-json line with both text and image blocks (verify via Rust log).

### Step 3 — Setting + toggle (~20 min)

1. `harness.imageVision.enabled` in `HarnessSettings`, default true.
2. Settings → Claude Coverage row with hint copy.
3. i18n strings (he/en).

**Exit:** Toggle off → `@<path>` text-ref path runs; toggle on → vision path runs. Verified via Rust log.

### Step 4 — Composer chip badge + rejection notices (~30 min)

1. Attachment chip shows a small `[vision]` badge when toggle is on and MIME is supported.
2. After `fireSend`, listen for any `vision/rejected` notice the Rust side emits when an image was too large or wrong type; render in the chat with file name + reason.

**Exit:** Paste a screenshot → chip shows vision badge → send → screenshot reaches claude as pixels (verify claude can describe it).

### Step 5 — QA pass (~30 min)

1. Send a single screenshot. Verify claude describes it.
2. Send a 6 MB image. Verify rejection notice.
3. Send a `.tiff` (unsupported). Verify fallback to `@<path>`.
4. Send 9 images in one prompt. Verify cap warning (8 sent + 1 rejected).
5. Toggle vision off. Send a screenshot. Verify `@<path>` flow runs.

## Risks / tradeoffs

- **Token cost balloon.** Vision images cost real input tokens. Defaults to on — power users who care about cost can toggle off.
- **Pre-Claude-3 models can't vision.** Toggling on with an older model means claude errors; we surface but don't gate.
- **Base64 expansion: 33% overhead.** A 4 MB raw image becomes ~5.3 MB on the wire. Within the per-image cap but bigger than feels right. No mitigation in v0.1; future polish could compress before encode.

## Open questions

- Should non-image attachments (PDFs, etc.) keep the `@<path>` path even when vision is on? **Lean yes** — vision is for image MIME types only.
- Should we cache the base64 encoding across resends? **No** — keep it stateless; encode cost is small relative to network.
- Should the wire format include the original filename in some metadata block? **No** — Anthropic's image block doesn't have a filename slot; the model usually doesn't need it.

## Security (rule 13)

- File read is restricted to the attachments dir (already true).
- Hard 5 MB raw cap before encode — prevents memory blow-up.
- MIME sniff from extension only (no magic-byte detection in v0.1; trust the extension since files came from Glyph's own paste/drop pipeline).
- Encoded bytes go to claude via the existing stdin channel; no new network paths.

## Observability (rule 14)

- `[vision wire] images=N bytes=B`
- `[vision encode] path=… mime=… bytes=…`
- `[vision rejected] path=… reason=oversize|unsupported_mime|read_failed`
- `[vision toggle]` on flip

## Settings (rule 15)

| Key | Default | UI label |
|---|---|---|
| `harness.imageVision.enabled` | `true` | Send images as vision input (Claude 3+) / שלח תמונות כקלט ויזואלי |

---

## What ships at end of Phase 6b

✅ `vision.rs` encoder + tests
✅ `image_paths` threaded through `start_session` and `send_user_message`
✅ Settings toggle (default on)
✅ Composer chip vision badge
✅ Rejection notices in chat
✅ Observability logs at every step
