"""Install the hybrid icon set:
 - small tray sizes (16/24/32/48): simplified two-disc mark in brand colors
 - larger sizes (64/128/256): GPT hand-tuned full Glyph mark

Windows uses the small embedded sizes for tray + title bar + small Alt-Tab.
The simplified mark renders sharp at sub-pixel scale because it has no thin
strokes and no interior cutouts. Larger sizes (Explorer thumbnail, About box,
installer) get the full brand mark, where the detail survives.

Other artifacts (icon.png 512, icon.icns, Square*Logo) keep the full mark.
"""
from pathlib import Path
import shutil
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"
SIMP = ROOT / "logo"

# 32x32.png is the runtime tray source via default_window_icon().
RUNTIME_TRAY_SRC = SIMP / "simplified-32.png"

# Icon.ico embedded sizes: simplified at small, full at large.
ICO_LAYERS = [
    (16,  SIMP / "simplified-16.png"),
    (24,  SIMP / "simplified-24.png"),
    (32,  SIMP / "simplified-32.png"),
    (48,  SIMP / "simplified-48.png"),
    (64,  GPT  / "glyph-tray-64.png"),
    (128, GPT  / "glyph-tray-128.png"),
    (256, GPT  / "glyph-tray-256.png"),
]

def main() -> None:
    shutil.copyfile(RUNTIME_TRAY_SRC, ICONS / "32x32.png")
    print(f"[hybrid] 32x32.png  <- simplified-32.png  (runtime tray source)")

    # Order largest first so Pillow writes a useful "default" entry.
    layers_desc = sorted(ICO_LAYERS, key=lambda x: -x[0])
    images = []
    for size, path in layers_desc:
        img = Image.open(path).convert("RGBA")
        if img.size != (size, size):
            img = img.resize((size, size), Image.LANCZOS)
        images.append(img)
        kind = "simplified" if size <= 48 else "full"
        print(f"[hybrid] ico {size:3}x{size:<3} <- {path.name}  ({kind})")

    images[0].save(
        ICONS / "icon.ico",
        format="ICO",
        append_images=images[1:],
    )
    print(f"[hybrid] icon.ico built ({len(images)} sizes)")

if __name__ == "__main__":
    main()
