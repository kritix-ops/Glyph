"""Diagnostic: rebuild icon.ico with solid GREEN at small sizes so we can
tell at a glance whether the user has been looking at the .exe resource
icon (taskbar button) instead of the tray icon (which is solid RED).

After this lands, if the icon turns green → taskbar. If red → tray.
If still navy/teal → something else cached entirely.
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"
GREEN = (0, 200, 0, 255)

SMALL_SIZES = [16, 24, 32, 48]
LARGE_LAYERS = [
    (64,  GPT / "glyph-tray-64.png"),
    (128, GPT / "glyph-tray-128.png"),
    (256, GPT / "glyph-tray-256.png"),
]

def green(size: int) -> Image.Image:
    return Image.new("RGBA", (size, size), GREEN)

def main() -> None:
    layers = []
    for size in sorted(SMALL_SIZES + [s for s, _ in LARGE_LAYERS], reverse=True):
        if size in SMALL_SIZES:
            img = green(size)
            tag = "DIAG-GREEN"
        else:
            src = dict(LARGE_LAYERS)[size]
            img = Image.open(src).convert("RGBA")
            tag = src.name
        layers.append(img)
        print(f"[diag-green] ico {size:3} <- {tag}")
    layers[0].save(ICONS / "icon.ico", format="ICO", append_images=layers[1:])
    print(f"[diag-green] icon.ico rebuilt ({len(layers)} sizes, small=GREEN)")

if __name__ == "__main__":
    main()
