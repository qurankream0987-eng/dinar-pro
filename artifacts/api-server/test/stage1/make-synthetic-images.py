"""Synthetic, license-free product images for the Stage 1 vision benchmark.

Every image is drawn here from primitives: no photos, no brands, no real people.
Run: python3 -I test/stage1/make-synthetic-images.py <outdir>
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "stage1-images")
OUT.mkdir(parents=True, exist_ok=True)
SIZE = (448, 448)


def font(size):
    for name in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def canvas(color=(245, 245, 240)):
    image = Image.new("RGB", SIZE, color)
    return image, ImageDraw.Draw(image)


def mug(draw, x, y, scale=1.0, color=(200, 30, 40)):
    w, h = int(150 * scale), int(180 * scale)
    draw.rectangle([x, y, x + w, y + h], fill=color, outline=(60, 10, 10), width=4)
    draw.ellipse([x, y - int(20 * scale), x + w, y + int(20 * scale)], fill=(230, 80, 90), outline=(60, 10, 10), width=4)
    draw.arc([x + w - int(30 * scale), y + int(40 * scale), x + w + int(60 * scale), y + int(130 * scale)], -90, 90, fill=(60, 10, 10), width=int(14 * scale))


def laptop(draw, x, y):
    draw.rectangle([x, y, x + 220, y + 140], fill=(40, 40, 45), outline=(20, 20, 20), width=4)
    draw.rectangle([x + 12, y + 12, x + 208, y + 128], fill=(90, 150, 220))
    draw.polygon([(x - 25, y + 150), (x + 245, y + 150), (x + 265, y + 185), (x - 45, y + 185)], fill=(150, 150, 155), outline=(60, 60, 60))
    for row in range(3):
        for col in range(10):
            draw.rectangle([x - 10 + col * 26, y + 156 + row * 9, x + 8 + col * 26, y + 162 + row * 9], fill=(90, 90, 95))


def phone(draw, x, y, cracked=False):
    draw.rounded_rectangle([x, y, x + 170, y + 330], radius=24, fill=(25, 25, 30), outline=(10, 10, 10), width=4)
    draw.rectangle([x + 12, y + 30, x + 158, y + 300], fill=(30, 110, 160))
    draw.ellipse([x + 75, y + 308, x + 95, y + 324], fill=(60, 60, 60))
    if cracked:
        lines = [((x + 40, y + 60), (x + 95, y + 140)), ((x + 95, y + 140), (x + 150, y + 120)), ((x + 95, y + 140), (x + 70, y + 230)),
                 ((x + 70, y + 230), (x + 130, y + 290)), ((x + 95, y + 140), (x + 20, y + 170)), ((x + 70, y + 230), (x + 15, y + 260))]
        for a, b in lines:
            draw.line([a, b], fill=(235, 235, 235), width=4)


def bottle(draw, x, y):
    draw.rectangle([x + 40, y, x + 80, y + 40], fill=(30, 90, 200))
    draw.polygon([(x + 40, y + 40), (x + 80, y + 40), (x + 115, y + 90), (x + 5, y + 90)], fill=(170, 210, 240), outline=(80, 120, 160))
    draw.rectangle([x + 5, y + 90, x + 115, y + 330], fill=(170, 210, 240), outline=(80, 120, 160), width=3)


def save(image, name):
    image.save(OUT / name, "PNG", optimize=True)


image, draw = canvas(); mug(draw, 130, 140); save(image, "clear-mug.png")
save(image.filter(ImageFilter.GaussianBlur(9)), "blurry-mug.png")
image, draw = canvas(); mug(draw, 40, 150, 0.8, (30, 120, 60)); mug(draw, 250, 150, 0.8, (30, 120, 60)); save(image, "two-angles-mug.png")

image, draw = canvas((235, 230, 220))
draw.rectangle([20, 60, 520, 380], fill=(250, 250, 250), outline=(0, 0, 0), width=5)
draw.text((60, 120), "SOLAR PANEL", font=font(64), fill=(10, 60, 140))
draw.text((60, 210), "400 W  MONO", font=font(64), fill=(10, 10, 10))
save(image.crop((90, 0, 448, 448)).resize(SIZE), "cropped-label.png")

image, draw = canvas(); laptop(draw, 40, 120); mug(draw, 330, 200, 0.55); save(image, "multi-product.png")
image, draw = canvas(); phone(draw, 140, 60, cracked=True); save(image, "defect-cracked-phone.png")
image, draw = canvas(); bottle(draw, 165, 60); save(image, "no-brand-bottle.png")
print("wrote", sorted(path.name for path in OUT.iterdir()))
