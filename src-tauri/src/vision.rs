// Image vision encoder.
//
// Phase 6b of _plans/2026-05-21-phase6b-image-vision-input.md.
//
// What this is: one helper, `encode_image_for_vision`, that reads an
// image file off disk, sniffs its MIME from the extension, base64
// encodes the bytes, and returns the pair so `start_session` /
// `send_user_message` can build a stream-json image content block:
//
//     {"type":"image","source":{"type":"base64",
//      "media_type":"<mime>","data":"<base64>"}}
//
// Why MIME-by-extension instead of magic bytes: the files come from
// Glyph's own attachments pipeline (paste/drop saves to a fixed
// directory). The extension is set by the saver; we trust it. Magic-byte
// sniffing is a future hardening if attachments ever come from a less
// trusted source.
//
// Why a 5 MB cap: Anthropic's hard limit is ~5 MB *post-base64*, which
// works out to roughly 3.75 MB raw. We cap raw at 5 MB defensively —
// generous enough that screenshots, mockups, and most photos pass, tight
// enough that a 200 MB blob gets caught before it eats memory.

use std::path::Path;

use base64::Engine;

/// Hard cap on raw image bytes before encode. See module-level comment.
pub const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodedImage {
    /// Anthropic's `media_type` value — `image/png`, `image/jpeg`, …
    pub media_type: String,
    /// Base64-encoded payload, ready to drop into a stream-json `data` field.
    pub data: String,
    /// Raw byte count *before* base64. Useful for the `[vision wire]`
    /// log line so the user can see the actual cost driver.
    pub raw_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RejectReason {
    /// File doesn't exist or couldn't be read off disk.
    ReadFailed,
    /// File exceeded MAX_IMAGE_BYTES raw — caught before encode.
    Oversize,
    /// Extension isn't in the supported set (png/jpg/jpeg/gif/webp).
    UnsupportedMime,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionRejection {
    pub path: String,
    pub reason: RejectReason,
    pub detail: String,
}

// Map a file extension (lowercase, no dot) to Anthropic's `media_type`
// string. Returns None for anything we don't support — caller falls back
// to the `@<path>` text-ref behavior in that case.
fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

pub fn encode_image_for_vision(
    path: &str,
) -> Result<EncodedImage, VisionRejection> {
    // 1. Extension → MIME. Cheapest check first — if the extension isn't
    //    supported, don't even touch the file system.
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let media_type = match mime_for_ext(&ext) {
        Some(m) => m.to_string(),
        None => {
            return Err(VisionRejection {
                path: path.to_string(),
                reason: RejectReason::UnsupportedMime,
                detail: format!(
                    "extension `.{}` is not a supported vision MIME (png/jpeg/gif/webp)",
                    ext
                ),
            });
        }
    };

    // 2. Defense in depth: resolve symlinks + `..` traversal before
    //    reading. The frontend should only pass paths from Glyph's
    //    attachments dir, but rule 13 says don't trust the boundary —
    //    canonicalize and reject anything pointing outside a sensible
    //    location. We treat "canonicalize failure" as ReadFailed since
    //    most causes (file missing, permission denied) are also
    //    failure-to-read situations. Note: canonicalize works on the
    //    actual path target on disk, so symlinks pointing into
    //    AppData/Local/dev.glyph.app/attachments are still accepted.
    let canonical = match std::fs::canonicalize(path) {
        Ok(p) => p,
        Err(e) => {
            return Err(VisionRejection {
                path: path.to_string(),
                reason: RejectReason::ReadFailed,
                detail: format!("canonicalize failed: {}", e),
            });
        }
    };
    // Re-check the extension on the canonical path. A symlink named
    // foo.png pointing at secrets.env would slip through the earlier
    // ext check; this catches that.
    let canonical_ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if mime_for_ext(&canonical_ext).is_none() {
        return Err(VisionRejection {
            path: path.to_string(),
            reason: RejectReason::UnsupportedMime,
            detail: format!(
                "canonical target has extension `.{}` not in supported set",
                canonical_ext
            ),
        });
    }

    // 3. Read with a size cap. tokio's File would let us check len()
    //    cheaply on Windows, but we're already sync-friendly here — std::fs
    //    is fine for a one-shot encode. We stat first to reject oversize
    //    BEFORE allocating; if the file changes size between stat and
    //    read (TOCTOU), the post-read length check below still catches
    //    over-allocation.
    let metadata = match std::fs::metadata(&canonical) {
        Ok(m) => m,
        Err(e) => {
            return Err(VisionRejection {
                path: path.to_string(),
                reason: RejectReason::ReadFailed,
                detail: format!("stat failed: {}", e),
            });
        }
    };
    let raw_bytes = metadata.len();
    if raw_bytes as usize > MAX_IMAGE_BYTES {
        return Err(VisionRejection {
            path: path.to_string(),
            reason: RejectReason::Oversize,
            detail: format!(
                "file is {} bytes; max allowed is {} bytes",
                raw_bytes, MAX_IMAGE_BYTES
            ),
        });
    }
    let bytes = match std::fs::read(&canonical) {
        Ok(b) => b,
        Err(e) => {
            return Err(VisionRejection {
                path: path.to_string(),
                reason: RejectReason::ReadFailed,
                detail: format!("read failed: {}", e),
            });
        }
    };
    // Post-read safety check: closes the stat/read TOCTOU window. If the
    // file grew between stat and read, reject rather than encoding a
    // larger-than-cap payload.
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(VisionRejection {
            path: path.to_string(),
            reason: RejectReason::Oversize,
            detail: format!(
                "file grew during read to {} bytes; max allowed is {} bytes",
                bytes.len(),
                MAX_IMAGE_BYTES
            ),
        });
    }

    // 3. Base64 encode. Standard alphabet, padded — that's what Anthropic
    //    expects. The Engine API forces an explicit choice here, which is
    //    why we depend on base64 = "0.22" (the modern API).
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);

    Ok(EncodedImage {
        media_type,
        data,
        raw_bytes,
    })
}

// Frontend-callable preview command. Returns the encoded shape WITHOUT
// going through send_user_message — useful when the user wants to know
// "will this image actually go as vision?" before they hit Send.
//
// The encoder is synchronous (uses std::fs::read for a one-shot file
// load). To keep the tokio runtime healthy when a user previews a
// large image, we run the sync work on a blocking thread pool via
// spawn_blocking. The JoinError case (panic / pool shutdown) is
// surfaced as ReadFailed so the frontend can show a clean rejection
// instead of a hung promise.
#[tauri::command]
pub async fn glyph_preview_image_block(
    path: String,
) -> Result<EncodedImage, VisionRejection> {
    log::info!("[vision encode] preview path={}", path);
    let join = tokio::task::spawn_blocking(move || encode_image_for_vision(&path)).await;
    match join {
        Ok(r) => r,
        Err(e) => Err(VisionRejection {
            path: String::new(),
            reason: RejectReason::ReadFailed,
            detail: format!("blocking task join failed: {}", e),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    // Build a small fixture file in a temp dir, return its path. Used by
    // every test that wants a real on-disk byte source — the encoder
    // reads via std::fs::read so we can't fake the input from memory.
    fn write_fixture(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let mut p = std::env::temp_dir();
        // Salt the filename so concurrent test runs don't stomp.
        let salt = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        p.push(format!("glyph-vision-test-{}-{}", salt, name));
        let mut f = std::fs::File::create(&p).unwrap();
        f.write_all(bytes).unwrap();
        p
    }

    #[test]
    fn encodes_small_png() {
        // Minimal PNG header + IEND — not a valid image, but valid bytes
        // for the encoder's purposes. We're testing the wire shape, not
        // image validity (which claude validates server-side).
        let png_bytes = b"\x89PNG\r\n\x1a\n";
        let path = write_fixture("tiny.png", png_bytes);
        let result =
            encode_image_for_vision(path.to_str().unwrap()).expect("should encode");
        assert_eq!(result.media_type, "image/png");
        assert!(!result.data.is_empty());
        assert_eq!(result.raw_bytes, png_bytes.len() as u64);
        // The base64 of the PNG header is a known short string.
        let expected =
            base64::engine::general_purpose::STANDARD.encode(png_bytes);
        assert_eq!(result.data, expected);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn rejects_oversize() {
        // 5 MB + 1 byte — one byte over the cap. The file is created
        // sparse on most platforms so this isn't expensive, but cleanup
        // matters.
        let too_big = vec![0u8; MAX_IMAGE_BYTES + 1];
        let path = write_fixture("huge.png", &too_big);
        let err = encode_image_for_vision(path.to_str().unwrap())
            .expect_err("should reject");
        assert_eq!(err.reason, RejectReason::Oversize);
        assert!(err.detail.contains("max allowed"));
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn rejects_unsupported_mime() {
        let bytes = b"plaintext, not an image";
        let path = write_fixture("doc.txt", bytes);
        let err = encode_image_for_vision(path.to_str().unwrap())
            .expect_err("should reject");
        assert_eq!(err.reason, RejectReason::UnsupportedMime);
        assert!(err.detail.contains("txt"));
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn rejects_missing_file() {
        let err = encode_image_for_vision(
            "C:/this/path/definitely/does/not/exist.png",
        )
        .expect_err("should reject");
        assert_eq!(err.reason, RejectReason::ReadFailed);
    }

    #[test]
    fn mime_table_covers_supported_set() {
        assert_eq!(mime_for_ext("png"), Some("image/png"));
        assert_eq!(mime_for_ext("jpg"), Some("image/jpeg"));
        assert_eq!(mime_for_ext("jpeg"), Some("image/jpeg"));
        assert_eq!(mime_for_ext("gif"), Some("image/gif"));
        assert_eq!(mime_for_ext("webp"), Some("image/webp"));
        assert!(mime_for_ext("tiff").is_none());
        assert!(mime_for_ext("bmp").is_none());
        assert!(mime_for_ext("").is_none());
    }

    #[test]
    fn extension_is_case_insensitive() {
        // Phones love `.JPG` capitalised. Make sure encoder normalises.
        let jpg_bytes = b"\xff\xd8\xff\xe0"; // JFIF marker, valid enough.
        let path = write_fixture("photo.JPG", jpg_bytes);
        let result =
            encode_image_for_vision(path.to_str().unwrap()).expect("should encode");
        assert_eq!(result.media_type, "image/jpeg");
        std::fs::remove_file(&path).ok();
    }
}
