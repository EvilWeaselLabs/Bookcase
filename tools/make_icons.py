"""Draws the app icons (black tile, off-white book spines on a shelf) as PNGs using only the standard library."""
import os
import struct
import zlib

BG = (0, 0, 0)
SPINES = [  # x, width, height (fractions of the icon), colour
    (0.24, 0.10, 0.44, (230, 225, 214)),
    (0.355, 0.075, 0.36, (150, 145, 135)),
    (0.445, 0.12, 0.48, (230, 225, 214)),
    (0.58, 0.08, 0.40, (110, 106, 98)),
]
SHELF_Y = 0.70
SHELF = (0.18, 0.82, 0.018, (230, 225, 214))


def draw(size):
    px = [[BG for _ in range(size)] for _ in range(size)]

    def rect(x0, y0, x1, y1, col):
        for y in range(max(0, int(y0)), min(size, int(y1))):
            row = px[y]
            for x in range(max(0, int(x0)), min(size, int(x1))):
                row[x] = col

    for x, w, h, col in SPINES:
        rect(x * size, (SHELF_Y - h) * size, (x + w) * size, SHELF_Y * size, col)
    # A leaning book, drawn as a sheared stack of rows.
    lean_h = int(0.42 * size)
    for i in range(lean_h):
        y = SHELF_Y * size - i
        x0 = 0.69 * size + i * 0.32
        rect(x0, y - 1, x0 + 0.075 * size, y, (190, 184, 172))
    x0, x1, t, col = SHELF
    rect(x0 * size, SHELF_Y * size, x1 * size, (SHELF_Y + t) * size, col)
    return px


def write_png(path, px):
    h = len(px)
    w = len(px[0])
    raw = b''.join(b'\x00' + bytes(c for p in row for c in p) for row in px)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(png)


if __name__ == '__main__':
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')
    os.makedirs(out, exist_ok=True)
    for s in (180, 192, 512):
        write_png(os.path.join(out, 'icon-%d.png' % s), draw(s))
