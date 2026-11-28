#!/usr/bin/env python3
"""Draw Helm's icon and README header images. A development script, not part
of the plugin at run time; it needs Pillow (`pip install pillow`) and the
macOS system font SF Pro (/System/Library/Fonts/SFNS.ttf).

    python3 scripts/render-brand.py icon       # both icons, and the plugin's icon.png
    python3 scripts/render-brand.py header     # both headers, from the two icons

Writes:
  assets/brand/icon-light.png     1024x1024, the icon in its light (default) version
  assets/brand/icon-dark.png      1024x1024, the same icon for dark backgrounds
  .claude-plugin/icon.png         the light version: the plugin's listing icon
                                  (the manifest takes one icon, no dark variant)
  docs/images/header-dark.png     1280x640, README header for a dark theme
  docs/images/header-light.png    1280x640, README header for a light theme

The icon is Helm's own layout: a chat window with the tall, narrow pane
docked on its right, three project rows in it with the status colours of the
pane's v2 look. The headers place the English pane screenshot
docs/images/screens/en/<theme>-overview.png on the right (README
"Screenshots"); without it they draw a neutral pane outline instead.
Headers are saved as 256-colour PNGs to keep them small.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = '/System/Library/Fonts/SFNS.ttf'
BRAND = os.path.join(ROOT, 'assets', 'brand')

THEMES = {
    'dark': {'page': '#1f1e1d', 'text': '#f1efe8', 'muted': '#b4b2a9', 'edge': '#3a3936', 'faint': '#30302e'},
    'light': {'page': '#faf9f5', 'text': '#1f1e1c', 'muted': '#5f5e5a', 'edge': '#dedcd4', 'faint': '#ebe9e2'},
}
NAME = 'Helm Pane'  # the display name (plugin.json displayName)
TAGLINE = 'See every Claude Code session,'
TAGLINE_2 = 'grouped by project, in one pane.'

# ── the icon ──
# Drawn on a 16-unit grid (1 unit = 64 px at 1024, 2 px at 32, 1 px at 16).
# Strokes are 1 unit wide and centred on half units, fills sit on whole
# units, so edges land on whole pixels at 16 and 32. Tile radius 3.6 units.

SS = 4
N = 1024 * SS
U = N / 16
RADIUS = 3.6
INK = '#1f1e1c'
GREEN, AMBER, BLUE = '#639922', '#ef9f27', '#378add'
VERSIONS = {
    # tile top, tile bottom, tile edge, frame line, pane fill, chat bars, title bars
    'light': ('#fdfcf9', '#ebe8de', (0, 0, 0, 38), INK, '#e6f1fb', '#d3d1c7', '#5f5e5a'),
    'dark': ('#3a3935', '#1f1e1d', (255, 255, 255, 30), '#f1efe8', (255, 255, 255, 22), '#5f5e5a', '#b4b2a9'),
}


def u(v):
    return v * U


def rgba(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (255,)


def tile(top, bottom, edge):
    """Rounded tile: a vertical gradient, a soft sheen on the upper part and a
    hairline inner edge."""
    mask = Image.new('L', (N, N), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, N - 1, N - 1], radius=u(RADIUS), fill=255)
    grad = Image.new('RGBA', (1, N))
    t0, b0 = rgba(top), rgba(bottom)
    for y in range(N):
        f = y / (N - 1)
        grad.putpixel((0, y), tuple(round(t0[i] + (b0[i] - t0[i]) * f) for i in range(4)))
    img = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    img.paste(grad.resize((N, N)), (0, 0), mask)
    sheen = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen)
    for i in range(round(u(6))):
        sd.line([(0, i), (N, i)], fill=(255, 255, 255, round(22 * (1 - i / u(6)))))
    sheen.putalpha(Image.composite(sheen.getchannel('A'), Image.new('L', (N, N), 0), mask))
    img = Image.alpha_composite(img, sheen)
    rim = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    ImageDraw.Draw(rim).rounded_rectangle([0, 0, N - 1, N - 1], radius=u(RADIUS), outline=edge, width=round(u(0.18)))
    return Image.alpha_composite(img, rim)


def bar(d, x0, y0, x1, y1, color):
    d.rounded_rectangle([u(x0), u(y0), u(x1), u(y1)], radius=u((y1 - y0) / 2), fill=color)


def icon(version, size=1024):
    """The window: stroke edges on whole units, inside x 3..13, y 4..12; the
    divider fills x 7..8, so the pane is x 8..13 (5 units) and the chat 3..7.
    Project rows sit on whole units from the top, as the pane lists them."""
    top, bottom, edge, line, pane, chat_bar, title_bar = VERSIONS[version]
    img = tile(top, bottom, edge)
    lay = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(lay)
    d.rectangle([u(8), u(4), u(13), u(12)], fill=pane)
    d.rounded_rectangle([u(2), u(3), u(14), u(13)], radius=u(2), outline=line, width=round(u(1)))
    d.rectangle([u(7), u(4), u(8), u(12)], fill=line)
    bar(d, 4, 5, 6, 6, chat_bar)
    bar(d, 4, 7, 5.5, 8, chat_bar)
    for y, c in ((5, GREEN), (7, AMBER), (9, BLUE)):
        d.ellipse([u(9), u(y), u(10), u(y + 1)], fill=c)
        bar(d, 10.5, y, 12, y + 1, title_bar)
    img = Image.alpha_composite(img, lay)
    return img.resize((size, size), Image.LANCZOS)


# ── the headers ──

def font(size, weight):
    f = ImageFont.truetype(FONT, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def header(theme, ss=2):
    t = THEMES[theme]
    W, H = 1280 * ss, 640 * ss
    img = Image.new('RGB', (W, H), t['page'])
    d = ImageDraw.Draw(img)
    s = lambda v: round(v * ss)

    # Left: the icon in this theme's version, the name, the tagline.
    ic = Image.open(os.path.join(BRAND, f'icon-{theme}.png')).convert('RGBA').resize((s(128), s(128)), Image.LANCZOS)
    img.paste(ic, (s(88), s(178)), ic)
    d.text((s(88), s(334)), NAME, font=font(s(72), 'Semibold'), fill=t['text'])
    body = font(s(30), 'Regular')
    d.text((s(88), s(428)), TAGLINE, font=body, fill=t['muted'])
    d.text((s(88), s(470)), TAGLINE_2, font=body, fill=t['muted'])

    # Right: the pane screenshot in a framed card, scaled to fit.
    shot = os.path.join(ROOT, 'docs', 'images', 'screens', 'en', f'{theme}-overview.png')
    if os.path.exists(shot):
        im = Image.open(shot).convert('RGB')
        box_w, box_h = s(520), s(560)
        r = min(box_w / im.width, box_h / im.height)
        im = im.resize((round(im.width * r), round(im.height * r)), Image.LANCZOS)
        x = W - s(72) - im.width
        y = (H - im.height) // 2
        pad = s(1)
        d.rounded_rectangle([x - pad, y - pad, x + im.width + pad, y + im.height + pad], radius=s(14), outline=t['edge'], width=s(2))
        mask = Image.new('L', im.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], radius=s(12), fill=255)
        img.paste(im, (x, y), mask)
    else:
        # No screenshot yet: a neutral outline of the pane (no data), the
        # same size and place a screenshot would take.
        print(f'note: {os.path.relpath(shot, ROOT)} not found, header drawn with a pane outline')
        x0, y0, x1, y1 = W - s(72) - s(400), s(56), W - s(72), H - s(56)
        line, faint = t['edge'], t['faint']
        d.rounded_rectangle([x0, y0, x1, y1], radius=s(18), outline=line, width=s(3))
        d.line([x0, y0 + s(64), x1, y0 + s(64)], fill=line, width=s(3))
        d.rounded_rectangle([x0 + s(28), y0 + s(24), x0 + s(140), y0 + s(40)], radius=s(8), fill=faint)
        for i, dot in enumerate(('#639922', '#ef9f27', '#378add')):
            y = y0 + s(104) + i * s(132)
            d.rounded_rectangle([x0 + s(24), y - s(20), x1 - s(24), y + s(92)], radius=s(12), outline=line, width=s(2))
            d.ellipse([x0 + s(48), y, x0 + s(68), y + s(20)], fill=dot)
            d.rounded_rectangle([x0 + s(84), y + s(2), x0 + s(84) + s(200 - 30 * i), y + s(18)], radius=s(8), fill=faint)
            d.rounded_rectangle([x0 + s(84), y + s(40), x0 + s(84) + s(140), y + s(52)], radius=s(6), fill=faint)
    return img.resize((1280, 640), Image.LANCZOS)


def main():
    what = sys.argv[1:] or ['header']
    if 'icon' in what:
        os.makedirs(BRAND, exist_ok=True)
        for version in VERSIONS:
            im = icon(version)
            im.save(os.path.join(BRAND, f'icon-{version}.png'), optimize=True)
            if version == 'light':
                im.save(os.path.join(ROOT, '.claude-plugin', 'icon.png'), optimize=True)
    if 'header' in what:
        os.makedirs(os.path.join(ROOT, 'docs', 'images'), exist_ok=True)
        for theme in THEMES:
            im = header(theme).quantize(256, method=Image.Quantize.FASTOCTREE)
            im.save(os.path.join(ROOT, 'docs', 'images', f'header-{theme}.png'), optimize=True)


if __name__ == '__main__':
    main()
