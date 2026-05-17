"""Binary-edge pixel-art rendering of the two-disc Glyph mark.

No anti-aliasing: every pixel is either fully opaque palette-color or fully
transparent. Result is razor-sharp at native size (no fuzzy edges) but has
visibly chunky stair-stepping. This is how Windows 95 / Win2k era icons
were authored.

We generate sizes 16/20/24/32 by deciding per-pixel which disc it belongs
to via geometric inclusion (no draw library involved).
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "logo" / "_pixel_art"
OUT.mkdir(exist_ok=True)

NAVY = (47, 68, 90, 255)
TEAL = (43, 190, 147, 255)
CLEAR = (0, 0, 0, 0)

def render(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), CLEAR)
    px = img.load()
    # Disc centers in unit coords (mirror the simplified mark layout).
    r = 0.42 * size
    cx_t, cy_t = 0.40 * size, 0.60 * size  # teal disc (back, lower-left)
    cx_n, cy_n = 0.60 * size, 0.40 * size  # navy disc (front, upper-right)
    for y in range(size):
        for x in range(size):
            # Pixel centers at +0.5.
            px_c = x + 0.5
            py_c = y + 0.5
            in_navy = (px_c - cx_n) ** 2 + (py_c - cy_n) ** 2 <= r * r
            in_teal = (px_c - cx_t) ** 2 + (py_c - cy_t) ** 2 <= r * r
            if in_navy:
                px[x, y] = NAVY
            elif in_teal:
                px[x, y] = TEAL
    return img

def main() -> None:
    for sz in (16, 20, 24, 32):
        img = render(sz)
        img.save(OUT / f"pixel-{sz}.png", format="PNG", optimize=True)
        print(f"[pixel-art] pixel-{sz}.png")

if __name__ == "__main__":
    main()
