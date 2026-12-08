"""Draw the PNG app icons (same design as icons/icon.svg). Usage: python tools/make_icons.py"""
from PIL import Image, ImageDraw

def draw(size, maskable=False):
    s = size / 512
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if maskable:
        d.rectangle([0, 0, size, size], fill='#2f6b45')
        # keep artwork inside the 80% safe zone
        s *= 0.8
        off = size * 0.1
    else:
        d.rounded_rectangle([0, 0, size - 1, size - 1], radius=112 * s, fill='#2f6b45')
        off = 0
    def R(x0, y0, x1, y1, r, fill):
        d.rounded_rectangle([off + x0 * s, off + y0 * s, off + x1 * s, off + y1 * s], radius=r * s, fill=fill)
    R(136, 112, 256, 170, 14, '#e9a3a0')
    R(96, 150, 416, 400, 22, '#f4f6f1')
    R(96, 150, 416, 206, 22, '#b6d7a8')
    d.rectangle([off + 96 * s, off + 184 * s, off + 416 * s, off + 206 * s], fill='#b6d7a8')
    for y, x1 in ((262, 362), (312, 300), (362, 246)):
        R(139, y - 11, x1 + 11, y + 11, 11, '#26212d')
    return img

for n in (180, 192, 512):
    draw(n).save(f'icons/icon-{n}.png', optimize=True)
draw(512, maskable=True).save('icons/icon-maskable-512.png', optimize=True)
print('icons written')
