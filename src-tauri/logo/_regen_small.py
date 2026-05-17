"""Re-sharpen the tray-critical sizes that Tauri's CLI generated without unsharp.

- icons/32x32.png — fed to TrayIconBuilder via default_window_icon()
- icons/icon.ico — Windows taskbar/installer icon, embeds 16/24/32/48/64/128/256

We rebuild these from symbol-master.png with Lanczos resize + UnsharpMask on the
sizes <= 48 px so logo details stay crisp at tray scale on Windows.
"""
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "logo" / "symbol-master.png"
OUT = ROOT / "icons"

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

def sharpen_for(size: int, img: Image.Image) -> Image.Image:
    if size <= 48:
        return img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=180, threshold=0))
    if size <= 96:
        return img.filter(ImageFilter.UnsharpMask(radius=0.8, percent=110, threshold=0))
    return img

def resized(master: Image.Image, size: int) -> Image.Image:
    img = master.resize((size, size), Image.LANCZOS)
    return sharpen_for(size, img)

def main() -> None:
    master = Image.open(SRC).convert("RGBA")
    print(f"[regen-small] source {SRC.name} {master.size}")

    # 32x32 PNG (tray-critical via default_window_icon)
    thirty_two = resized(master, 32)
    thirty_two.save(OUT / "32x32.png", format="PNG", optimize=True)
    print("[regen-small] 32x32.png")

    # 128x128 PNG (also re-emit with mild sharpening so window icon is crisp)
    one_two_eight = resized(master, 128)
    one_two_eight.save(OUT / "128x128.png", format="PNG", optimize=True)
    print("[regen-small] 128x128.png")

    # 128x128@2x.png is 256x256
    two_five_six = resized(master, 256)
    two_five_six.save(OUT / "128x128@2x.png", format="PNG", optimize=True)
    print("[regen-small] 128x128@2x.png (256)")

    # icon.png — Tauri uses 512 for the source bundle PNG
    five_twelve = master.resize((512, 512), Image.LANCZOS)
    five_twelve.save(OUT / "icon.png", format="PNG", optimize=True)
    print("[regen-small] icon.png (512)")

    # icon.ico — multi-size, sharpened at small sizes.
    # Pillow embeds the main image + each append_images entry at its NATIVE size.
    # Do not pass sizes= here, or Pillow ignores append_images and only emits
    # the resized main image.
    ico_layers = [resized(master, s) for s in sorted(ICO_SIZES, reverse=True)]
    ico_layers[0].save(
        OUT / "icon.ico",
        format="ICO",
        append_images=ico_layers[1:],
    )
    print(f"[regen-small] icon.ico sizes={sorted(ICO_SIZES, reverse=True)}")

if __name__ == "__main__":
    main()
