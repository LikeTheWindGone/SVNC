#!/usr/bin/env python3
"""Generate media/icon.png without external image libraries.

The extension manifest requires a PNG icon. This script draws a small
repository/database icon with the letters SVN using only the Python standard
library, then writes a PNG (RGBA, 128x128).

Usage:
    python3 tools/make_icon.py
    python3 tools/make_icon.py -o /tmp/icon.png
"""

from __future__ import annotations

import argparse
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SIZE = 128

BLUE = (31, 78, 121, 255)
WHITE = (255, 255, 255, 255)

FONT = {
    "S": [
        "01110",
        "10000",
        "10000",
        "11110",
        "00001",
        "00001",
        "11110",
    ],
    "V": [
        "10001",
        "10001",
        "10001",
        "10001",
        "10001",
        "01010",
        "00100",
    ],
    "N": [
        "10001",
        "11001",
        "10101",
        "10011",
        "10001",
        "10001",
        "10001",
    ],
}


def set_pixel(pixels: bytearray, x: int, y: int, color: tuple[int, int, int, int]) -> None:
    if x < 0 or y < 0 or x >= SIZE or y >= SIZE:
        return
    offset = (y * SIZE + x) * 4
    pixels[offset:offset + 4] = bytes(color)


def fill_rect(pixels: bytearray, left: int, top: int, right: int, bottom: int,
              color: tuple[int, int, int, int]) -> None:
    for y in range(top, bottom + 1):
        for x in range(left, right + 1):
            set_pixel(pixels, x, y, color)


def in_rounded_rect(x: int, y: int, left: int, top: int, right: int, bottom: int, radius: int) -> bool:
    if x < left or x > right or y < top or y > bottom:
        return False
    if x < left + radius and y < top + radius:
        return (x - (left + radius)) ** 2 + (y - (top + radius)) ** 2 <= radius ** 2
    if x > right - radius and y < top + radius:
        return (x - (right - radius)) ** 2 + (y - (top + radius)) ** 2 <= radius ** 2
    if x < left + radius and y > bottom - radius:
        return (x - (left + radius)) ** 2 + (y - (bottom - radius)) ** 2 <= radius ** 2
    if x > right - radius and y > bottom - radius:
        return (x - (right - radius)) ** 2 + (y - (bottom - radius)) ** 2 <= radius ** 2
    return True


def draw_database(pixels: bytearray) -> None:
    cx, rx, ry = 64, 32, 9
    top_y, bottom_y, body_bottom = 36, 82, 86
    for y in range(top_y - ry, body_bottom + ry + 1):
        for x in range(cx - rx, cx + rx + 1):
            top_cap = ((x - cx) / rx) ** 2 + ((y - top_y) / ry) ** 2 <= 1
            bottom_cap = ((x - cx) / rx) ** 2 + ((y - bottom_y) / ry) ** 2 <= 1
            body = top_y <= y <= body_bottom
            if top_cap or bottom_cap or body:
                set_pixel(pixels, x, y, WHITE)
    # Bands make the cylinder read as a database/repository.
    for band_y in (52, 68):
        for y in range(band_y, band_y + 2):
            for x in range(cx - rx, cx + rx + 1):
                set_pixel(pixels, x, y, BLUE)
    # Top rim.
    for x in range(cx - rx, cx + rx + 1):
        for y in range(top_y - ry, top_y + 1):
            value = ((x - cx) / rx) ** 2 + ((y - top_y) / ry) ** 2
            if 0.78 <= value <= 1.0:
                set_pixel(pixels, x, y, BLUE)


def draw_text(pixels: bytearray) -> None:
    scale = 3
    spacing = 3
    text = "SVN"
    width = len(text) * 5 * scale + (len(text) - 1) * spacing
    start_x = (SIZE - width) // 2
    start_y = 98
    for index, char in enumerate(text):
        glyph = FONT[char]
        glyph_x = start_x + index * (5 * scale + spacing)
        for row, line in enumerate(glyph):
            for column, bit in enumerate(line):
                if bit != "1":
                    continue
                left = glyph_x + column * scale
                top = start_y + row * scale
                fill_rect(pixels, left, top, left + scale - 1, top + scale - 1, WHITE)


def build_pixels() -> bytearray:
    pixels = bytearray(SIZE * SIZE * 4)
    for y in range(SIZE):
        for x in range(SIZE):
            if in_rounded_rect(x, y, 4, 4, 123, 123, 24):
                set_pixel(pixels, x, y, BLUE)
    draw_database(pixels)
    draw_text(pixels)
    return pixels


def png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_icon(destination: Path | str | None = None) -> Path:
    path = Path(destination) if destination else ROOT / "media" / "icon.png"
    pixels = build_pixels()
    raw = bytearray()
    for y in range(SIZE):
        raw.append(0)
        raw.extend(pixels[y * SIZE * 4:(y + 1) * SIZE * 4])
    compressed = zlib.compress(bytes(raw), 9)
    ihdr = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", compressed)
        + png_chunk(b"IEND", b"")
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)
    return path


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate the SVNC extension icon PNG")
    parser.add_argument("-o", "--output", default=None, help="output PNG path")
    args = parser.parse_args()
    path = write_icon(args.output)
    print(f"Wrote {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
