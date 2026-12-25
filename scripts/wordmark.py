#!/usr/bin/env python3
"""Outlines the product name into logos/final and the app. A text stand-in until there is a drawn logo.

  curl -LO https://github.com/google/fonts/raw/main/ofl/goldman/Goldman-Bold.ttf   (SIL OFL)
  python3 scripts/wordmark.py Goldman-Bold.ttf        (needs: pip install fonttools)
"""
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

NAME = "Full Circle"
WORD_SPACE = 0.7  # share of the font's own space
MARK = "M19.577 18.526A10 10 0 1 1 19.577 5.474L15.607 8.254A5.2 5.2 0 1 0 15.607 15.746ZM20.724 7.112A10 10 0 0 1 20.724 16.888L16.754 14.108A5.2 5.2 0 0 0 16.754 9.892Z"

root = Path(__file__).resolve().parent.parent
font = TTFont(sys.argv[1])
glyphs, cmap, advance = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]


def draw(pen, scale=1, dx=0, dy=0):
    x = 0
    for ch in NAME:
        g = cmap[ord(ch)]
        glyphs[g].draw(TransformPen(pen, (scale, 0, 0, -scale, dx + x * scale, dy)))
        x += advance[g][0] * (WORD_SPACE if ch == " " else 1)


def word(height):
    """The name as one path, cropped to its ink, `height` tall. Returns (path, width)."""
    b = BoundsPen(glyphs)
    draw(b)
    x0, y0, x1, y1 = b.bounds
    s = height / (y1 - y0)
    p = SVGPathPen(glyphs, ntos=lambda n: f"{n:.1f}".rstrip("0").rstrip("."))
    draw(p, s, -x0 * s, -y0 * s)
    return p.getCommands(), (x1 - x0) * s


def svg(w, h, color, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {round(w)} {h}" fill="{color}">{body}</svg>\n'


# Lockup proportions match Lockup in app/src/one-context/parts.tsx: word 0.45x the mark, gap 0.2x.
H = 508
small, small_w = word(H * 0.45)
lockup = (f'<path transform="scale({H / 20}) translate(-2 -2)" d="{MARK}"/>'
          f'<path transform="translate({H * 1.2:.1f} {H * 0.275:.1f})" d="{small}"/>')
big, big_w = word(288)
for suffix, color in {"": "currentColor", "-black": "#000000", "-white": "#FFFFFF"}.items():
    (root / f"logos/final/wordmark{suffix}.svg").write_text(svg(big_w, 288, color, f'<path d="{big}"/>'))
    (root / f"logos/final/logo{suffix}.svg").write_text(svg(H * 1.2 + small_w, H, color, lockup))
(root / "app/src/one-context/brand/wordmark.svg").write_text(svg(big_w, 288, "currentColor", f'<path d="{big}"/>'))
