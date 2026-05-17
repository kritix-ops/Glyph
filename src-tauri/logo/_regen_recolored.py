"""Install recolored-backup PNGs as the small icon sizes.

Strategy: at 16/24/32/48 use the EXACT backup pixel structure (which was
sharp originally) recolored to the new brand. At 64/128/256 use GPT's
full Glyph mark so brand identity stays intact at sizes that can render it.
"""
from pathlib import Path
import shutil
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"
RECOL = ROOT / "logo" / "_recolored"

# 32x32.png is what TrayIconBuilder reads at runtime via default_window_icon.
RUNTIME_TRAY_SRC = RECOL / "recolored-32.png"

ICO_LAYERS = [
    (16,  RECOL / "recolored-16.png"),
    (24,  RECOL / "recolored-24.png"),
    (32,  RECOL / "recolored-32.png"),
    (48,  RECOL / "recolored-48.png"),
    (64,  GPT   / "glyph-tray-64.png"),
    (128, GPT   / "glyph-tray-128.png"),
    (256, GPT   / "glyph-tray-256.png"),
]

def main() -> None:
    shutil.copyfile(RUNTIME_TRAY_SRC, ICONS / "32x32.png")
    print(f"[recolored-hybrid] 32x32.png  <- recolored-32.png")

    images = []
    for size, path in sorted(ICO_LAYERS, key=lambda x: -x[0]):
        img = Image.open(path).convert("RGBA")
        if img.size != (size, size):
            img = img.resize((size, size), Image.LANCZOS)
        images.append(img)
        kind = "recolored-backup" if size <= 48 else "full-glyph"
        print(f"[recolored-hybrid] ico {size:3} <- {path.name} ({kind})")

    images[0].save(ICONS / "icon.ico", format="ICO", append_images=images[1:])
    print(f"[recolored-hybrid] icon.ico built ({len(images)} sizes)")

if __name__ == "__main__":
    main()
