"""Reset icon.ico + small PNGs to the full Glyph brand mark at every size.

User's call (post-diagnosis): the taskbar icon is read from icon.ico embedded
in app.exe. They want the FULL Glyph mark (rings + interior "8") to be that
icon, not the simplified two-disc backup design I was experimenting with.

Source for every size: the GPT hand-tuned tray PNGs in icons/gpt-icons/,
which were rendered specifically for tray-class sizes and survive small-pixel
rendering better than naive Lanczos downscales of the master.
"""
from pathlib import Path
import shutil
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ICONS = ROOT / "icons"
GPT = ICONS / "gpt-icons"

# tray-16.png is loaded by lib.rs via include_bytes! for the runtime
# tray icon. 32x32.png is the bundle default; keeps title-bar etc. consistent.
TOP_LEVEL_COPIES = {
    "glyph-tray-16.png":  "tray-16.png",
    "glyph-tray-32.png":  "32x32.png",
    "glyph-tray-64.png":  "64x64.png",
    "glyph-tray-128.png": "128x128.png",
    "glyph-tray-256.png": "128x128@2x.png",
}

# Multi-size icon.ico for the .exe resource (taskbar / Alt-Tab / Explorer)
ICO_LAYERS = [
    (16,  GPT / "glyph-tray-16.png"),
    (24,  GPT / "glyph-tray-24.png"),
    (32,  GPT / "glyph-tray-32.png"),
    (48,  GPT / "glyph-tray-48.png"),
    (64,  GPT / "glyph-tray-64.png"),
    (128, GPT / "glyph-tray-128.png"),
    (256, GPT / "glyph-tray-256.png"),
]

def main() -> None:
    for src_name, dest_name in TOP_LEVEL_COPIES.items():
        src = GPT / src_name
        if not src.exists():
            print(f"[full-glyph] skip {src_name} (missing)")
            continue
        shutil.copyfile(src, ICONS / dest_name)
        print(f"[full-glyph] copy {src_name} -> {dest_name}")

    images = []
    for size, path in sorted(ICO_LAYERS, key=lambda x: -x[0]):
        img = Image.open(path).convert("RGBA")
        if img.size != (size, size):
            img = img.resize((size, size), Image.LANCZOS)
        images.append(img)
        print(f"[full-glyph] ico {size:3} <- {path.name}")
    images[0].save(ICONS / "icon.ico", format="ICO", append_images=images[1:])
    print(f"[full-glyph] icon.ico built ({len(images)} sizes)")

if __name__ == "__main__":
    main()
