"""Makes src/logo.h from assets/brand/oneping-mark.png: python tools/gen_logo.py (no packages needed).

The mark is one black shape, so the screen stores only its coverage (LVGL A8, coloured when drawn)."""
import pathlib
import struct
import zlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
SOURCE = ROOT / "assets/brand/oneping-mark.png"
TARGET = ROOT / "apps/agent-esp32/src/logo.h"


def read_png(path):
    data = path.read_bytes()
    pos, idat = 8, b""
    while pos < len(data):
        size, kind = struct.unpack(">I4s", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + size]
        if kind == b"IHDR":
            w, h, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            idat += body
        pos += size + 12
    assert depth == 8 and interlace == 0 and color in (2, 6), "expected an 8-bit RGB(A) PNG"
    n = 4 if color == 6 else 3
    raw, stride = zlib.decompress(idat), w * n
    rows, before = [], bytearray(stride)
    for y in range(h):
        start = y * (stride + 1)
        kind, row = raw[start], bytearray(raw[start + 1 : start + 1 + stride])
        for i in range(stride):
            a = row[i - n] if i >= n else 0
            b = before[i]
            c = before[i - n] if i >= n else 0
            if kind == 1:
                p = a
            elif kind == 2:
                p = b
            elif kind == 3:
                p = (a + b) // 2
            elif kind == 4:
                e = a + b - c
                p = min((abs(e - a), 0, a), (abs(e - b), 1, b), (abs(e - c), 2, c))[2]
            else:
                p = 0
            row[i] = (row[i] + p) & 255
        rows.append(row)
        before = row
    # Coverage of black: opaque and dark.
    return w, h, [
        [(255 - sum(r[x * n : x * n + 3]) // 3) * (r[x * n + 3] if n == 4 else 255) // 255 for x in range(w)]
        for r in rows
    ]


def scale(w, h, px, size):
    out = []
    for y in range(size):
        y0, y1 = y * h // size, max((y + 1) * h // size, y * h // size + 1)
        for x in range(size):
            x0, x1 = x * w // size, max((x + 1) * w // size, x * w // size + 1)
            out.append(sum(sum(px[j][x0:x1]) for j in range(y0, y1)) // ((y1 - y0) * (x1 - x0)))
    return bytes(out)


def png(size, alpha):
    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    raw = b"".join(
        b"\0" + b"".join(bytes((0, a)) for a in alpha[y * size : (y + 1) * size]) for y in range(size)
    )
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 4, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def array(name, data, align=""):
    lines = [", ".join(map(str, data[i : i + 24])) for i in range(0, len(data), 24)]
    return f"{align}static const uint8_t {name}[] = {{\n    " + ",\n    ".join(lines) + "};\n"


w, h, px = read_png(SOURCE)
text = "#pragma once\n// The OnePing mark, made by tools/gen_logo.py. Do not edit.\n#include <cstdint>\n\n"
text += "// For the board's web page (/logo.png).\n" + array("LOGO_PNG", png(96, scale(w, h, px, 96)))
text += "\n#if HAS_SCREEN\n"
for size in (48, 180):
    text += array(f"LOGO_{size}", scale(w, h, px, size), "alignas(128) ")
text += "#endif\n"
TARGET.write_text(text, encoding="utf8", newline="\n")
print(TARGET, len(text) // 1024, "KB of source")
