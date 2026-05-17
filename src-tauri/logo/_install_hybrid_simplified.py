"""Hybrid install:
- small (16/24/32/48): downscale glyph-symbol-simplified-1024.png with Lanczos
  and a size-aware unsharp pass. Two solid discs — survives 24x24 taskbar
  rendering with crisp edges.
- large (64/128/256): GPT hand-tuned full Glyph mark (rings + interior "8")
  for Explorer thumbnails, About dialog, installer.

The simplified mark also becomes 32x32.png (Tauri window default) and
tray-16.png (runtime system-tray icon loaded via Image::from_bytes).
"""
from pathlib import Path
import shutil
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"
SIMPLIFIED_MASTER = GPT / "glyph-symbol-simplified-1024.png"

SMALL_TARGETS = {
    "tray-16.png":  16,
    "32x32.png":    32,
}

LARGE_COPIES = {
    "glyph-tray-64.png":  "64x64.png",
    "glyph-tray-128.png": "128x128.png",
    "glyph-tray-256.png": "128x128@2x.png",
}

ICO_LAYERS_SIMPLIFIED = [16, 24, 32, 48]
ICO_LAYERS_FULL = [
    (64,  "glyph-tray-64.png"),
    (128, "glyph-tray-128.png"),
    (256, "glyph-tray-256.png"),
]

def sharpen_for(size: int, img: Image.Image) -> Image.Image:
    if size <= 48:
        return img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=180, threshold=0))
    if size <= 96:
        return img.filter(ImageFilter.UnsharpMask(radius=0.8, percent=110, threshold=0))
    return img

def downscale(master: Image.Image, size: int) -> Image.Image:
    return sharpen_for(size, master.resize((size, size), Image.LANCZOS))

def main() -> None:
    master = Image.open(SIMPLIFIED_MASTER).convert("RGBA")
    if master.size[0] != master.size[1]:
        raise SystemExit(f"master must be square, got {master.size}")
    print(f"[hybrid-simp] master {SIMPLIFIED_MASTER.name} {master.size}")

    for dest_name, size in SMALL_TARGETS.items():
        img = downscale(master, size)
        img.save(ICONS / dest_name, format="PNG", optimize=True)
        print(f"[hybrid-simp] {dest_name} {size}x{size} <- simplified master")

    for src_name, dest_name in LARGE_COPIES.items():
        src = GPT / src_name
        if src.exists():
            shutil.copyfile(src, ICONS / dest_name)
            print(f"[hybrid-simp] {dest_name} <- {src_name} (full Glyph)")

    images = []
    for size in sorted(ICO_LAYERS_SIMPLIFIED + [s for s, _ in ICO_LAYERS_FULL], reverse=True):
        if size in ICO_LAYERS_SIMPLIFIED:
            img = downscale(master, size)
            tag = "simplified"
        else:
            src_name = dict(ICO_LAYERS_FULL)[size]
            img = Image.open(GPT / src_name).convert("RGBA")
            if img.size != (size, size):
                img = img.resize((size, size), Image.LANCZOS)
            tag = src_name
        images.append(img)
        print(f"[hybrid-simp] ico {size:3} <- {tag}")
    images[0].save(ICONS / "icon.ico", format="ICO", append_images=images[1:])
    print(f"[hybrid-simp] icon.ico built ({len(images)} sizes)")

if __name__ == "__main__":
    main()
