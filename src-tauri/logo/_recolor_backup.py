"""Recolor the extracted backup ICO frames from old palette to new brand palette.

Yoav's call: the backup 32x32 was sharp; reuse the exact backup pixel structure
(including anti-aliasing) and only shift the two palette colors to the new brand.

Old palette: navy #3C5A75, green #28B482
New palette: navy #2F445A, teal #2BBE93

For each opaque-ish pixel:
  - compute squared distance to each old palette color
  - weight = inverse-distance, normalized
  - new RGB = weight * new_navy + (1-weight) * new_teal
  - keep alpha unchanged (this preserves the AA edges Yoav remembered)
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
EXTRACT = ROOT / "logo" / "_backup_extract"
OUT = ROOT / "logo" / "_recolored"
OUT.mkdir(exist_ok=True)

OLD_NAVY = (60, 90, 117)
OLD_GREEN = (40, 180, 130)
NEW_NAVY = (47, 68, 90)
NEW_TEAL = (43, 190, 147)

SIZES = (16, 24, 32, 48, 64, 128, 256)

def recolor_pixel(p):
    r, g, b, a = p
    if a == 0:
        return p
    d_navy = (r - OLD_NAVY[0])**2 + (g - OLD_NAVY[1])**2 + (b - OLD_NAVY[2])**2
    d_green = (r - OLD_GREEN[0])**2 + (g - OLD_GREEN[1])**2 + (b - OLD_GREEN[2])**2
    eps = 1.0
    w_navy = 1.0 / (d_navy + eps)
    w_green = 1.0 / (d_green + eps)
    s = w_navy + w_green
    w_navy, w_green = w_navy / s, w_green / s
    nr = round(w_navy * NEW_NAVY[0] + w_green * NEW_TEAL[0])
    ng = round(w_navy * NEW_NAVY[1] + w_green * NEW_TEAL[1])
    nb = round(w_navy * NEW_NAVY[2] + w_green * NEW_TEAL[2])
    return (nr, ng, nb, a)

def main() -> None:
    for sz in SIZES:
        src = EXTRACT / f"backup-{sz}.png"
        if not src.exists():
            print(f"[recolor] skip {sz} (no backup frame)")
            continue
        img = Image.open(src).convert("RGBA")
        out = Image.new("RGBA", img.size)
        out.putdata([recolor_pixel(p) for p in img.getdata()])
        dest = OUT / f"recolored-{sz}.png"
        out.save(dest, format="PNG", optimize=True)
        print(f"[recolor] {sz}x{sz} -> {dest.name}")

if __name__ == "__main__":
    main()
