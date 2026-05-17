"""Regenerate Windows Store Square*Logo PNGs + StoreLogo from symbol-master.png.

Tauri's `tauri icon` CLI does not produce these sizes, so they were left from
an older icon set. We resize with Lanczos and apply a mild unsharp mask on the
smallest sizes to keep edges crisp at tray-class resolutions.
"""
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "logo" / "symbol-master.png"
OUT = ROOT / "icons"

SIZES = {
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

# Sharpen aggressively for tray-class sizes; less for mid sizes; none for large.
def sharpen_for(size: int, img: Image.Image) -> Image.Image:
    if size <= 48:
        return img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=180, threshold=0))
    if size <= 96:
        return img.filter(ImageFilter.UnsharpMask(radius=0.8, percent=110, threshold=0))
    return img

def main() -> None:
    master = Image.open(SRC).convert("RGBA")
    print(f"[regen] source {SRC.name} {master.size}")
    for name, size in SIZES.items():
        resized = master.resize((size, size), Image.LANCZOS)
        resized = sharpen_for(size, resized)
        dest = OUT / name
        resized.save(dest, format="PNG", optimize=True)
        print(f"[regen] {name} {size}x{size}")

if __name__ == "__main__":
    main()
