#!/usr/bin/env python3
"""Makes every logo file from design/brand/symbol.svg and wordmark.svg, the two drawn originals.

  python3 scripts/brand.py        (Mac only, needs Xcode and: brew install librsvg)
"""
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
brand = root / "design/brand"
INK, PAPER, WHITE = "#111111", "#FBFAF7", "#FFFFFF"


def load(name):
    s = (brand / f"{name}.svg").read_text()
    w, h = (round(float(n)) for n in re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', s).groups())
    d = " ".join(" ".join(re.findall(r'<path d="([^"]+)"', s)).split())
    # The wordmark is a potrace file: ten times the size and upside down.
    flip = f' transform="matrix(.1 0 0 -.1 0 {h})"' if "scale(0.1" in s else ""
    return w, h, f'<path{flip} d="{d}"/>'


def svg(w, h, body, fill, extra=""):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {round(w)} {round(h)}" fill="{fill}"{extra}>{body}</svg>\n'


def write(path, text):
    f = root / path
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text)


SW, SH, SYMBOL = load("symbol")
WW, WH, WORD = load("wordmark")


def symbol(box, size, weight=0):
    """The spiral centred in a square box. Weight thickens it, in source units, so small sizes keep the thin tail."""
    s = size / max(SW, SH)
    line = f' stroke-width="{weight}" stroke-linejoin="round"' if weight else ""
    return f'<g transform="translate({(box - SW * s) / 2:.3f} {(box - SH * s) / 2:.3f}) scale({s:.5f})"{line}>{SYMBOL}</g>'


# Lockup: wordmark at 0.8x the symbol, gap 0.3x. Lockup in parts.tsx and .brand on the site match it.
k = SH * 0.8 / WH
gap = SH * 0.3
lockup = f'{SYMBOL}<g transform="translate({SW + gap:.1f} {SH * 0.1:.1f}) scale({k:.4f})">{WORD}</g>'
for suffix, color in {"": INK, "-white": WHITE}.items():
    write(f"design/brand/logo{suffix}.svg", svg(SW + gap + WW * k, SH, lockup, color))
write("design/brand/symbol-white.svg", svg(SW, SH, SYMBOL, WHITE))
write("design/brand/wordmark-white.svg", svg(WW, WH, WORD, WHITE))

# In the app, on the server's approve page and on the account pages, color follows the text.
mark = svg(SW, SH, SYMBOL, "currentColor")
word = svg(WW, WH, WORD, "currentColor")
write("app/src/one-context/brand/symbol.svg", mark)
write("app/src/one-context/brand/wordmark.svg", word)
write("server/icons/full-circle.svg", mark)
write("account/convex/brand.ts", "// Made by scripts/brand.py.\n" + "".join(f"export const {n} = `{s.strip()}`;\n" for n, s in (("SYMBOL", mark), ("WORDMARK", word))))

# Browser tab: black, or white when the browser is dark.
css = f"<style>g{{fill:{INK};stroke:{INK}}}@media(prefers-color-scheme:dark){{g{{fill:{WHITE};stroke:{WHITE}}}}}</style>"
for path in ("app/public/favicon.svg", "landing/favicon.svg"):
    write(path, svg(32, 32, css + symbol(32, 31, 10), INK))

# The site.
write("landing/brand/symbol.svg", svg(SW, SH, SYMBOL, INK))
write("landing/brand/wordmark.svg", svg(WW, WH, WORD, INK))
touch = svg(180, 180, f'<rect width="180" height="180" fill="{WHITE}"/>' + symbol(180, 138), INK)
subprocess.run(["rsvg-convert", "-o", root / "landing/brand/apple-touch-icon.png"], input=touch.encode(), check=True)

# Menu bar: 18pt, drawn as a vector so it is sharp at 1x and 2x. macOS tints it.
write("native/macos/StatusIcon.svg", svg(18, 18, symbol(18, 15.5, 14), "#000", ' width="18" height="18" stroke="#000"'))


def appicon(px):
    """macOS icon grid: an 824 tile on a 1024 canvas, 185.4 corners, soft shadow below.

    At 16 and 32px the tile snaps to whole pixels like Apple's own icons.
    """
    inset = {16: 64, 32: 64}.get(px, 100)
    side = 1024 - 2 * inset
    r = side * 0.225
    weight = {16: 26, 32: 12, 64: 4}.get(px, 0)
    size = {16: 660, 32: 610}.get(px, 540)
    defs = (
        '<defs><linearGradient id="t" x2="0" y2="1"><stop stop-color="#FFFFFF"/><stop offset="1" stop-color="#F4F2EC"/></linearGradient>'
        '<filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feGaussianBlur stdDeviation="10"/></filter></defs>'
    )
    tile = f'x="{inset}" y="{inset}" width="{side}" height="{side}" rx="{r:.1f}"'
    return svg(
        1024, 1024,
        f'{defs}<rect {tile} transform="translate(0 10)" fill="#000" fill-opacity=".3" filter="url(#s)"/><rect {tile} fill="url(#t)"/>'
        f'<rect x="{inset + 1}" y="{inset + 1}" width="{side - 2}" height="{side - 2}" rx="{r - 1:.1f}" fill="none" stroke="#000" stroke-opacity=".08" stroke-width="2"/>'
        f'<g stroke="{INK}" stroke-width="0">{symbol(1024, size, weight)}</g>',
        INK,
    )


write("design/brand/appicon.svg", appicon(1024))
with tempfile.TemporaryDirectory() as t:
    icons = Path(t) / "AppIcon.iconset"
    catalog = Path(t) / "Icons.xcassets/AppIcon.appiconset"
    icons.mkdir()
    images = []
    for pt in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            px = pt * scale
            name = f"icon_{pt}x{pt}{'@2x' if scale == 2 else ''}.png"
            subprocess.run(["rsvg-convert", "-w", str(px), "-h", str(px), "-o", icons / name], input=appicon(px).encode(), check=True)
            images.append({"idiom": "mac", "size": f"{pt}x{pt}", "scale": f"{scale}x", "filename": name})
    subprocess.run(["iconutil", "-c", "icns", icons, "-o", root / "native/macos/AppIcon.icns"], check=True)

    # macOS 26 puts small .icns icons inside a second, gray tile. It draws a catalog icon as is.
    shutil.copytree(icons, catalog)
    (catalog / "Contents.json").write_text(json.dumps({"images": images, "info": {"author": "xcode", "version": 1}}))
    subprocess.run(
        ["xcrun", "actool", catalog.parent, "--compile", t, "--platform", "macosx", "--minimum-deployment-target", "13.0",
         "--app-icon", "AppIcon", "--output-partial-info-plist", Path(t) / "icon.plist"],
        check=True, stdout=subprocess.DEVNULL,
    )
    shutil.copy(Path(t) / "Assets.car", root / "native/macos/Assets.car")
