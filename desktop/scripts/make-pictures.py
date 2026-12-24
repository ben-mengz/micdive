"""Draws the app icon, the tray icons and the picture of the model test. Needs Pillow. Run: python scripts/make-pictures.py"""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent.parent
CLAY, PEACH, EMBER, IVORY, INK = (217, 119, 87), (244, 190, 164), (184, 78, 46), (250, 249, 245), (38, 37, 34)


def dive(draw: ImageDraw.ImageDraw, size: int, colour: tuple, width: float) -> None:
    """A microphone that dives below a wave."""
    s = size / 100
    w = round(width * s)
    draw.rounded_rectangle([39 * s, 16 * s, 61 * s, 56 * s], 11 * s, fill=colour)
    draw.arc([28 * s, 24 * s, 72 * s, 68 * s], 0, 180, fill=colour, width=w)
    draw.line([50 * s, 66 * s, 50 * s, 74 * s], fill=colour, width=w)
    for i in range(241):  # round dots along the wave
        x, y = 20 + i / 4, 81 - 4 * math.sin(i / 240 * 3 * math.pi)
        draw.ellipse([(x - width / 2) * s, (y - width / 2) * s, (x + width / 2) * s, (y + width / 2) * s], fill=colour)


def icon(size: int = 1024) -> Image.Image:
    big = Image.new("RGBA", (size, size))
    shade = Image.new("RGB", (size, size), CLAY)
    glow = Image.new("L", (size, size), 0)
    ImageDraw.Draw(glow).ellipse([-size * 0.2, -size * 0.35, size * 0.75, size * 0.5], fill=230)
    shade.paste(PEACH, mask=glow.resize((128, 128)).filter(ImageFilter.GaussianBlur(20)).resize((size, size), Image.BICUBIC))
    deep = Image.new("L", (size, size), 0)
    ImageDraw.Draw(deep).ellipse([size * 0.2, size * 0.7, size * 1.3, size * 1.6], fill=255)
    shade.paste(EMBER, mask=deep.resize((128, 128)).filter(ImageFilter.GaussianBlur(16)).resize((size, size), Image.BICUBIC))
    mask = Image.new("L", (size, size), 0)
    edge = round(size * 0.09)
    ImageDraw.Draw(mask).rounded_rectangle([edge, edge, size - edge, size - edge], size * 0.19, fill=255)
    big.paste(shade, mask=mask)
    mark = Image.new("RGBA", (size, size))
    dive(ImageDraw.Draw(mark), size, IVORY, 5)
    inner = mark.resize((round(size * 0.8),) * 2, Image.LANCZOS)
    big.alpha_composite(inner, (round(size * 0.1), round(size * 0.1)))
    return big


def tray(size: int, colour: tuple) -> Image.Image:
    big = Image.new("RGBA", (size * 8, size * 8))
    dive(ImageDraw.Draw(big), size * 8, colour, 8)
    return big.resize((size, size), Image.LANCZOS)


def model_check() -> Image.Image:
    """Known to src/model.mjs as CHECK: 1400 x 700, the disc at 1050, 490."""
    picture = Image.new("RGB", (1400, 700), (236, 238, 242))
    draw = ImageDraw.Draw(picture)
    draw.rectangle([0, 0, 1400, 44], fill=(52, 58, 70))
    for box in ([60, 90, 640, 150], [60, 180, 640, 240], [60, 270, 460, 330], [740, 90, 1340, 300], [60, 400, 640, 640]):
        draw.rounded_rectangle(box, 8, fill=(255, 255, 255), outline=(190, 196, 206), width=2)
    draw.ellipse([1050 - 26, 490 - 26, 1050 + 26, 490 + 26], fill=(214, 32, 32))
    return picture


if __name__ == "__main__":
    master = icon()
    master.save(HERE / "build" / "icon.png")
    master.resize((256, 256), Image.LANCZOS).save(HERE / "ui" / "icon.png")
    for scale, suffix in ((1, ""), (2, "@2x")):
        tray(18 * scale, (0, 0, 0)).save(HERE / "ui" / f"trayTemplate{suffix}.png")
        tray(16 * scale, CLAY).save(HERE / "ui" / f"tray{suffix}.png")
    model_check().save(HERE / "ui" / "model-check.png")
