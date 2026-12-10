# Draws the plugin's cover image (assets/cover.png) shown on the card in Orca's plugin list.
# Orca wants PNG/JPEG/WebP, at least 800x500, at most 1 MB. The card crops it to about 16:9,
# so everything important stays inside the middle band. Re-run after changing the layout:
#   python tools/make-cover.py
# Needs Pillow and Yu Gothic (Windows).
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, '..', 'assets')
W, H = 1600, 1000
SS = 2  # supersampling
FONT_DIR = 'C:/Windows/Fonts'

BG_TOP = (24, 27, 34)
BG_BOTTOM = (14, 16, 21)
PANEL = (31, 35, 44)
CARD = (40, 45, 56)
LINE = (58, 64, 78)
TEXT = (232, 235, 241)
MUTED = (150, 158, 172)
GREEN = (52, 199, 120)
AMBER = (234, 170, 60)

KIND_COLOR = {
    'request': (37, 99, 235),
    'reply': (13, 148, 136),
    'report': (21, 128, 61),
    'automation': (124, 58, 237),
}


def font(size, bold=True):
    name = 'YuGothB.ttc' if bold else 'YuGothM.ttc'
    return ImageFont.truetype(os.path.join(FONT_DIR, name), size * SS)


def s(*v):
    return tuple(int(x * SS) for x in v)


def mascot(mid, color, size):
    im = Image.open(os.path.join(ASSETS, 'mascots', f'{mid}-{color}.png')).convert('RGBA')
    im = im.resize((size * SS, size * SS), Image.LANCZOS)
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, im.size[0] - 1, im.size[1] - 1), fill=255)
    out = Image.new('RGBA', im.size, (0, 0, 0, 0))
    out.paste(im, (0, 0), mask)
    return out


def kind_icon(kind, size):
    im = Image.open(os.path.join(ASSETS, 'kinds', f'{kind}.png')).convert('RGBA')
    return im.resize((size * SS, size * SS), Image.LANCZOS)


def shadow(base, box, radius, blur=18, alpha=110):
    layer = Image.new('RGBA', base.size, (0, 0, 0, 0))
    x0, y0, x1, y1 = box
    ImageDraw.Draw(layer).rounded_rectangle(s(x0, y0 + 10, x1, y1 + 10), radius=radius * SS, fill=(0, 0, 0, alpha))
    layer = layer.filter(ImageFilter.GaussianBlur(blur * SS))
    base.alpha_composite(layer)


def main():
    img = Image.new('RGBA', (W * SS, H * SS))
    d = ImageDraw.Draw(img)
    for y in range(H * SS):
        t = y / (H * SS)
        d.line([(0, y), (W * SS, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(BG_TOP, BG_BOTTOM)) + (255,))
    # Faint dot grid, like Orca's canvas.
    for gx in range(20, W, 40):
        for gy in range(20, H, 40):
            d.ellipse(s(gx - 1.6, gy - 1.6, gx + 1.6, gy + 1.6), fill=(255, 255, 255, 16))

    # ---- Left: the Bots grid -------------------------------------------------------------
    lx0, ly0, lx1, ly1 = 90, 130, 790, 870
    shadow(img, (lx0, ly0, lx1, ly1), 28)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(s(lx0, ly0, lx1, ly1), radius=28 * SS, fill=PANEL, outline=LINE, width=2 * SS)
    d.text(s(lx0 + 40, ly0 + 34), 'Bots', font=font(40), fill=TEXT)
    d.rounded_rectangle(s(lx1 - 190, ly0 + 36, lx1 - 40, ly0 + 82), radius=23 * SS, fill=(37, 99, 235))
    d.text(s(lx1 - 115, ly0 + 59), '＋ 起動', font=font(24), fill=TEXT, anchor='mm')

    bots = [
        ('E1', 'f8cfa8', 'リサーチ', GREEN),
        ('J1', 'b3dbf4', 'コーダー', GREEN),
        ('G1', 'f4c4cf', 'レビュー', AMBER),
        ('H2', 'c5dfb5', '記録係', GREEN),
        ('O1', 'f6e3a1', '翻訳', MUTED),
        ('M1', 'c9b8e8', 'デザイン', GREEN),
    ]
    cw, ch, gap = 196, 290, 24
    gx0 = lx0 + 40
    gy0 = ly0 + 120
    for i, (mid, col, name, dot) in enumerate(bots):
        cx = gx0 + (i % 3) * (cw + gap)
        cy = gy0 + (i // 3) * (ch + gap)
        d.rounded_rectangle(s(cx, cy, cx + cw, cy + ch), radius=20 * SS, fill=CARD)
        m = mascot(mid, col, 128)
        img.alpha_composite(m, s(cx + (cw - 128) / 2, cy + 34))
        d = ImageDraw.Draw(img)
        d.ellipse(s(cx + cw / 2 + 38, cy + 136, cx + cw / 2 + 62, cy + 160), fill=dot, outline=CARD, width=4 * SS)
        d.text(s(cx + cw / 2, cy + 200), name, font=font(28), fill=TEXT, anchor='mm')
        d.rounded_rectangle(s(cx + 30, cy + 236, cx + cw - 30, cy + 274), radius=19 * SS, outline=LINE, width=2 * SS)
        d.text(s(cx + cw / 2, cy + 255), 'チャット', font=font(20, bold=False), fill=MUTED, anchor='mm')

    # ---- Right: the timeline -------------------------------------------------------------
    rx0, ry0, rx1, ry1 = 840, 130, 1510, 870
    shadow(img, (rx0, ry0, rx1, ry1), 28)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(s(rx0, ry0, rx1, ry1), radius=28 * SS, fill=PANEL, outline=LINE, width=2 * SS)
    d.text(s(rx0 + 40, ry0 + 34), 'タイムライン', font=font(40), fill=TEXT)

    events = [
        ('E1', 'f8cfa8', 'request', 'リサーチ → コーダー', '依頼: 調査結果をもとに実装', '10:02'),
        ('J1', 'b3dbf4', 'reply', 'コーダー → リサーチ', '返事: 了解、着手します', '10:03'),
        ('M1', 'c9b8e8', 'automation', '毎朝のまとめ', '自動化を実行しました', '10:15'),
        ('J1', 'b3dbf4', 'report', 'コーダー → レビュー', '完了報告: PR を出しました', '10:41'),
    ]
    line_x = rx0 + 82
    ey0 = ry0 + 140
    step = 158
    d.line(s(line_x, ey0 + 20, line_x, ey0 + step * (len(events) - 1) + 20), fill=LINE, width=4 * SS)
    for i, (mid, col, kind, who, msg, tm) in enumerate(events):
        ey = ey0 + i * step
        m = mascot(mid, col, 76)
        img.alpha_composite(m, s(line_x - 38, ey - 18))
        ic = kind_icon(kind, 32)
        d = ImageDraw.Draw(img)
        d.ellipse(s(line_x + 12, ey + 30, line_x + 48, ey + 66), fill=PANEL)
        img.alpha_composite(ic, s(line_x + 14, ey + 32))
        d = ImageDraw.Draw(img)
        bx0, by0, bx1, by1 = line_x + 70, ey - 18, rx1 - 36, ey + 102
        d.rounded_rectangle(s(bx0, by0, bx1, by1), radius=18 * SS, fill=CARD)
        d.rectangle(s(bx0, by0 + 16, bx0 + 6, by1 - 16), fill=KIND_COLOR[kind])
        d.text(s(bx0 + 26, by0 + 18), who, font=font(22, bold=False), fill=MUTED)
        d.text(s(bx1 - 22, by0 + 18), tm, font=font(22, bold=False), fill=MUTED, anchor='ra')
        d.text(s(bx0 + 26, by0 + 58), msg, font=font(28), fill=TEXT)

    out = img.resize((W, H), Image.LANCZOS).convert('RGB')
    path = os.path.join(ASSETS, 'cover.png')
    out.save(path, optimize=True)
    print(path, os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    main()
