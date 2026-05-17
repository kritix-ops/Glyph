"""Final fix: rebuild icon.ico with the recolored-backup pixel structure at
small sizes (16/24/32/48) and the full Glyph mark at large sizes (64/128/256).

Win11 taskbar reads the .exe's embedded icon resource (this icon.ico, baked
in via winres at compile time). At 100% DPI it picks the 24x24 or 32x32
entry. Earlier we proved this with the green diagnostic. Now we install the
real icon — pixel-identical to what was originally sharp, recolored to the
new brand palette.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"
RECOL = ROOT / "logo" / "_recolored"

LAYERS = [
    (16,  RECOL / "recolored-16.png"),
    (24,  RECOL / "recolored-24.png"),
    (32,  RECOL / "recolored-32.png"),
    (48,  RECOL / "recolored-48.png"),
    (64,  GPT   / "glyph-tray-64.png"),
    (128, GPT   / "glyph-tray-128.png"),
    (256, GPT   / "glyph-tray-256.png"),
]

def main() -> None:
    images = []
    for size, path in sorted(LAYERS, key=lambda x: -x[0]):
        img = Image.open(path).convert("RGBA")
        if img.size != (size, size):
            img = img.resize((size, size), Image.LANCZOS)
        images.append(img)
        kind = "recolored-backup" if size <= 48 else "full-glyph"
        print(f"[exe-icon] ico {size:3} <- {path.name}  ({kind})")
    images[0].save(ICONS / "icon.ico", format="ICO", append_images=images[1:])
    print(f"[exe-icon] icon.ico built ({len(images)} sizes)")

if __name__ == "__main__":
    main()
