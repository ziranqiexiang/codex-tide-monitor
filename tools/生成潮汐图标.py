from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter


PROJECT_ROOT = Path(__file__).resolve().parents[1]
BUILD_DIR = PROJECT_ROOT / "build"
BUILD_DIR.mkdir(parents=True, exist_ok=True)

scale = 4
size = 256
canvas_size = size * scale
image = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))

glow = Image.new("RGBA", image.size, (0, 0, 0, 0))
glow_draw = ImageDraw.Draw(glow)
glow_draw.ellipse((88, 88, canvas_size - 88, canvas_size - 88), fill=(73, 232, 201, 90))
glow = glow.filter(ImageFilter.GaussianBlur(45))
image.alpha_composite(glow)

draw = ImageDraw.Draw(image)
outer = (84, 84, canvas_size - 84, canvas_size - 84)
draw.arc(outer, 210, 500, fill=(79, 232, 199, 255), width=24)
draw.arc(outer, 145, 195, fill=(132, 110, 255, 235), width=24)

inner = (132, 132, canvas_size - 132, canvas_size - 132)
draw.ellipse(inner, fill=(11, 25, 45, 252), outline=(130, 165, 196, 90), width=7)

mask = Image.new("L", image.size, 0)
mask_draw = ImageDraw.Draw(mask)
mask_draw.ellipse(inner, fill=255)
water = Image.new("RGBA", image.size, (0, 0, 0, 0))
water_draw = ImageDraw.Draw(water)
water_top = int(canvas_size * 0.56)
wave = [
    (132, water_top + 12),
    (220, water_top - 18),
    (320, water_top + 8),
    (420, water_top + 20),
    (520, water_top - 12),
    (620, water_top - 22),
    (720, water_top + 4),
    (820, water_top + 18),
    (892, water_top - 6),
    (892, 892),
    (132, 892),
]
water_draw.polygon(wave, fill=(55, 215, 194, 235))
water.alpha_composite(Image.new("RGBA", image.size, (56, 114, 255, 35)))
water.putalpha(Image.composite(water.getchannel("A"), Image.new("L", image.size, 0), mask))
image.alpha_composite(water)

shine = Image.new("RGBA", image.size, (0, 0, 0, 0))
shine_draw = ImageDraw.Draw(shine)
shine_draw.ellipse((250, 218, 470, 330), fill=(255, 255, 255, 36))
shine = shine.filter(ImageFilter.GaussianBlur(25))
shine.putalpha(Image.composite(shine.getchannel("A"), Image.new("L", image.size, 0), mask))
image.alpha_composite(shine)

final_image = image.resize((size, size), Image.Resampling.LANCZOS)
final_image.save(BUILD_DIR / "icon.png")
final_image.save(BUILD_DIR / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

print(f"[已生成] {BUILD_DIR / 'icon.png'}")
print(f"[已生成] {BUILD_DIR / 'icon.ico'}")
