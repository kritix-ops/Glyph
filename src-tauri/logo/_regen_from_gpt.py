"""Install GPT's hand-tuned tray PNGs + tight master into the live icon set.

GPT produced two things in src-tauri/icons/gpt-icons/:
  1. glyph-tray-{16,20,24,32,48,64,128,256}.png — per-size hand-tuned renders
     for tray-class sizes (bold strokes that survive sub-pixel downsampling).
  2. glyph-symbol-tight-{512,1024,2048}.png — same logo with reduced canvas
     padding, so the mark fills more of the icon area at all sizes.

We:
  - Copy the hand-tuned tray PNGs into the standard tauri icon filenames.
  - Rebuild icons/icon.ico as a multi-size ICO embedding 16/24/32/48/64/128/256
    (GPT's .ico only had 16×16, which would force Windows to upscale for the
    title bar / Explorer thumbnail and look worse than the master-downscale).
  - Re-emit icon.png (512) directly from glyph-symbol-tight-512.png.
  - Regenerate Square*Logo + StoreLogo from glyph-symbol-tight-2048.png with
    Lanczos + size-aware unsharp.

icon.icns is regenerated separately via `npx tauri icon` on the tight master.
"""
from pathlib import Path
import shutil
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"

TRAY_COPIES = {
    "glyph-tray-32.png": "32x32.png",
    "glyph-tray-64.png": "64x64.png",
    "glyph-tray-128.png": "128x128.png",
    "glyph-tray-256.png": "128x128@2x.png",
}

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

SQUARE_SIZES = {
    "Square30x30Logo.png": 30,
    "Square44x44Logo.png": 44,
    "Square71x71Logo.png": 71,
    "Square89x89Logo.png": 89,
    "Square107x107Logo.png": 107,
    "Square142x142Logo.png": 142,
    "Square150x150Logo.png": 150,
    "Square284x284Logo.png": 284,
    "Square310x310Logo.png": 310,
    "StoreLogo.png": 50,
}

def sharpen_for(size: int, img: Image.Image) -> Image.Image:
    if size <= 48:
        return img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=180, threshold=0))
    if size <= 96:
        return img.filter(ImageFilter.UnsharpMask(radius=0.8, percent=110, threshold=0))
    return img

def install_tray_copies() -> None:
    for src_name, dest_name in TRAY_COPIES.items():
        src = GPT / src_name
        dest = ICONS / dest_name
        shutil.copyfile(src, dest)
        print(f"[gpt] copy {src_name} -> {dest_name}")

def build_multi_size_ico() -> None:
    # Each ICO entry is the GPT hand-tuned PNG at its native size; no resampling.
    # 20 is not a standard ICO size — skip it.
    layers = []
    for s in sorted(ICO_SIZES, reverse=True):
        layers.append(Image.open(GPT / f"glyph-tray-{s}.png").convert("RGBA"))
    layers[0].save(
        ICONS / "icon.ico",
        format="ICO",
        append_images=layers[1:],
    )
    print(f"[gpt] icon.ico built with sizes={sorted(ICO_SIZES, reverse=True)}")

def install_icon_png() -> None:
    shutil.copyfile(GPT / "glyph-symbol-tight-512.png", ICONS / "icon.png")
    print("[gpt] icon.png <- glyph-symbol-tight-512.png")

def regenerate_squares() -> None:
    master = Image.open(GPT / "glyph-symbol-tight-2048.png").convert("RGBA")
    print(f"[gpt] square master = glyph-symbol-tight-2048.png {master.size}")
    for name, size in SQUARE_SIZES.items():
        img = master.resize((size, size), Image.LANCZOS)
        img = sharpen_for(size, img)
        img.save(ICONS / name, format="PNG", optimize=True)
        print(f"[gpt] {name} {size}x{size}")

def main() -> None:
    install_tray_copies()
    build_multi_size_ico()
    install_icon_png()
    regenerate_squares()
    print("[gpt] done. Run `npx tauri icon src-tauri/icons/gpt-icons/glyph-symbol-tight-2048.png` separately for icon.icns,")
    print("[gpt] then re-run this script to re-apply the hand-tuned overrides.")

if __name__ == "__main__":
    main()
