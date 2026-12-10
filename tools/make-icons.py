# Draws the panel's icons as PNG into assets/ (Orca's Image refuses SVG files and data: URLs).
# Every icon is a coloured disc or rounded square with a white glyph, so it reads on both the
# light and the dark theme without a second set. Re-run after changing a colour or a glyph:
#   python tools/make-icons.py
# Needs Pillow, and a bold font (Segoe UI Bold on Windows, else DejaVu Sans Bold).
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets')
OUT = 64  # written size; the panel draws them at about 18 px
SS = 4  # supersampling for smooth edges
N = OUT * SS
WHITE = (255, 255, 255, 255)

# Keep in sync with src/icons.ts.
KIND_COLOR = {
    'request': '#2563eb',
    'question': '#b45309',
    'reply': '#0d9488',
    'report': '#15803d',
    'automation': '#7c3aed',
    'status': '#64748b',
}
BOT_COLORS = ['#2563eb', '#0891b2', '#059669', '#4d7c0f', '#c2410c', '#4f46e5', '#92400e', '#0f766e']
BOT_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
SPECIAL = {
    'owner': '#db2777',
    'worker': '#475569',
    'automation': '#7c3aed',
    'unknown': '#9ca3af',
}


def font(size):
    for name in ('segoeuib.ttf', 'arialbd.ttf', 'DejaVuSans-Bold.ttf'):
        for base in ('C:/Windows/Fonts', '/usr/share/fonts/truetype/dejavu', '/Library/Fonts'):
            path = os.path.join(base, name)
            if os.path.exists(path):
                return ImageFont.truetype(path, size)
    sys.exit('no bold font found')


def canvas(color, shape):
    img = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if shape == 'circle':
        d.ellipse((0, 0, N - 1, N - 1), fill=color)
    else:
        d.rounded_rectangle((0, 0, N - 1, N - 1), radius=int(N * 0.28), fill=color)
    return img, d


def p(x, y):
    return (x * N, y * N)


def line(d, pts, w=0.09):
    d.line([p(*q) for q in pts], fill=WHITE, width=int(N * w), joint='curve')
    r = N * w / 2
    for x, y in (pts[0], pts[-1]):
        d.ellipse((x * N - r, y * N - r, x * N + r, y * N + r), fill=WHITE)


def text(d, s, size=0.58, dy=0.0):
    f = font(int(N * size))
    box = d.textbbox((0, 0), s, font=f)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((N - w) / 2 - box[0], (N - h) / 2 - box[1] + dy * N), s, font=f, fill=WHITE)


GLYPHS = {}


def glyph(name):
    def wrap(fn):
        GLYPHS[name] = fn
        return fn

    return wrap


@glyph('send')  # 依頼: a paper plane
def _(d):
    d.polygon([p(0.24, 0.27), p(0.80, 0.50), p(0.24, 0.73), p(0.33, 0.50)], fill=WHITE)


@glyph('question')
def _(d):
    text(d, '?', 0.62, 0.01)


@glyph('reply')  # 返事: a speech bubble
def _(d):
    d.rounded_rectangle((*p(0.22, 0.26), *p(0.78, 0.64)), radius=int(N * 0.1), fill=WHITE)
    d.polygon([p(0.33, 0.6), p(0.48, 0.6), p(0.31, 0.78)], fill=WHITE)


@glyph('check')
def _(d):
    line(d, [(0.27, 0.52), (0.43, 0.68), (0.74, 0.34)], 0.11)


@glyph('bolt')
def _(d):
    d.polygon(
        [p(0.56, 0.18), p(0.28, 0.56), p(0.48, 0.56), p(0.42, 0.82), p(0.72, 0.44), p(0.52, 0.44)],
        fill=WHITE,
    )


@glyph('pulse')  # 状態
def _(d):
    line(d, [(0.2, 0.52), (0.36, 0.52), (0.45, 0.3), (0.56, 0.72), (0.64, 0.52), (0.8, 0.52)], 0.085)


@glyph('person')  # オーナー
def _(d):
    d.ellipse((*p(0.37, 0.2), *p(0.63, 0.46)), fill=WHITE)
    d.pieslice((*p(0.22, 0.52), *p(0.78, 1.04)), 180, 360, fill=WHITE)


@glyph('terminal')  # worker: a prompt ">_"
def _(d):
    line(d, [(0.25, 0.32), (0.43, 0.5), (0.25, 0.68)], 0.09)
    line(d, [(0.52, 0.68), (0.75, 0.68)], 0.09)


@glyph('bot')  # a bot whose name has no Latin initial
def _(d):
    d.rounded_rectangle((*p(0.24, 0.34), *p(0.76, 0.76)), radius=int(N * 0.1), fill=WHITE)
    line(d, [(0.5, 0.2), (0.5, 0.34)], 0.07)
    for x in (0.39, 0.61):
        d.ellipse((*p(x - 0.055, 0.5), *p(x + 0.055, 0.61)), fill=(0, 0, 0, 0))


@glyph('dash')
def _(d):
    line(d, [(0.32, 0.5), (0.68, 0.5)], 0.1)


@glyph('bell')
def _(d):
    d.ellipse((*p(0.32, 0.22), *p(0.68, 0.60)), fill=WHITE)
    d.polygon([p(0.32, 0.42), p(0.68, 0.42), p(0.75, 0.66), p(0.25, 0.66)], fill=WHITE)
    d.ellipse((*p(0.43, 0.71), *p(0.57, 0.82)), fill=WHITE)


def save(img, *parts):
    path = os.path.join(ROOT, *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.resize((OUT, OUT), Image.LANCZOS).save(path, optimize=True)


def bot_eyes_fix(img, color):
    # The bot glyph punches its eyes out to transparent; paint them back in the disc colour.
    d = ImageDraw.Draw(img)
    for x in (0.39, 0.61):
        d.ellipse((*p(x - 0.055, 0.5), *p(x + 0.055, 0.61)), fill=color)


KIND_GLYPH = {
    'request': 'send',
    'question': 'question',
    'reply': 'reply',
    'report': 'check',
    'automation': 'bolt',
    'status': 'pulse',
}

img, d = canvas('#1d4ed8', 'circle')
GLYPHS['bell'](d)
save(img, 'kinds', 'unread.png')

for kind, color in KIND_COLOR.items():
    img, d = canvas(color, 'square')
    GLYPHS[KIND_GLYPH[kind]](d)
    save(img, 'kinds', f'{kind}.png')

for name, g in (('owner', 'person'), ('worker', 'terminal'), ('automation', 'bolt'), ('unknown', 'dash')):
    img, d = canvas(SPECIAL[name], 'circle')
    GLYPHS[g](d)
    save(img, 'actors', f'{name}.png')

for i, color in enumerate(BOT_COLORS):
    for ch in BOT_CHARS:
        img, d = canvas(color, 'circle')
        text(d, ch.upper(), 0.56)
        save(img, 'actors', f'bot-{i}-{ch}.png')
    img, d = canvas(color, 'circle')
    GLYPHS['bot'](d)
    bot_eyes_fix(img, color)
    save(img, 'actors', f'bot-{i}.png')

print('icons written to', os.path.normpath(ROOT))
