#!/usr/bin/env python3
"""Generate the launcher icons (needs Pillow; build.sh puts it on PYTHONPATH).

  res/mipmap-xxxhdpi/ic_launcher.png     192x192 legacy icon (API 24/25)
  res/mipmap-xxxhdpi/ic_launcher_fg.png  432x432 adaptive-icon foreground (API 26+)
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

FONTS = [
    '/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf',
    '/usr/share/fonts/opentype/inter/Inter-Bold.otf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
]
INDIGO = (49, 46, 129, 255)      # #312E81
INDIGO_DARK = (30, 27, 75, 255)  # #1E1B4B
AMBER = (251, 191, 36, 255)      # #FBBF24
WHITE = (255, 255, 255, 255)


def font(size):
    for f in FONTS:
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default(size=size)


def draw_mark(d, cx, cy, scale):
    """White 'N2' with an amber bar under it, centred on (cx, cy)."""
    f = font(int(96 * scale))
    text = 'N2'
    l, t, r, b = d.textbbox((0, 0), text, font=f)
    w, h = r - l, b - t
    x = cx - w / 2 - l
    y = cy - h / 2 - t - 8 * scale
    d.text((x, y), text, font=f, fill=WHITE)
    bw, bh = 70 * scale, 9 * scale
    by = cy + h / 2 + 4 * scale
    d.rounded_rectangle([cx - bw / 2, by, cx + bw / 2, by + bh], radius=bh / 2, fill=AMBER)


def legacy(path, size=192):
    ss = 4
    S = size * ss
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = 8 * ss
    # vertical gradient rounded square
    grad = Image.new('RGBA', (S, S))
    gd = ImageDraw.Draw(grad)
    for yy in range(S):
        k = yy / (S - 1)
        c = tuple(int(INDIGO[i] * (1 - k) + INDIGO_DARK[i] * k) for i in range(3)) + (255,)
        gd.line([(0, yy), (S, yy)], fill=c)
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([pad, pad, S - pad, S - pad], radius=40 * ss,
                                           fill=255)
    img.paste(grad, (0, 0), mask)
    draw_mark(d, S / 2, S / 2, ss * size / 192)
    img.resize((size, size), Image.LANCZOS).save(path, optimize=True)


def foreground(path, size=432):
    ss = 2
    S = size * ss
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # adaptive icons: visible safe zone is the central 66/108 of the canvas
    draw_mark(d, S / 2, S / 2, ss * size / 192 * 0.62)
    img.resize((size, size), Image.LANCZOS).save(path, optimize=True)


def main():
    res = sys.argv[1]
    out = os.path.join(res, 'mipmap-xxxhdpi')
    os.makedirs(out, exist_ok=True)
    legacy(os.path.join(out, 'ic_launcher.png'))
    foreground(os.path.join(out, 'ic_launcher_fg.png'))
    print('icons written to', out)


if __name__ == '__main__':
    main()
