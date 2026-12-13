#!/usr/bin/env python3
"""Generate official Grantbound Studio app icons (.png, .ico, .icns) from the official Grantbound logo geometry."""
import math
import os
import struct
import zlib
from pathlib import Path

BG = (243, 234, 216)      # #f3ead8 warm parchment
DIAMOND = (122, 31, 22)   # #7a1f16 crimson mark
INK = (28, 20, 14)        # #1c140e espresso ink


def sample_logo(x: float, y: float, rounded_radius: float) -> tuple[int, int, int, int]:
    """Evaluate exact Grantbound logo color (RGBA) at coordinate (x, y) in [0, 64]^2."""
    # Rounded square mask
    if rounded_radius > 0:
        cx = max(rounded_radius, min(64.0 - rounded_radius, x))
        cy = max(rounded_radius, min(64.0 - rounded_radius, y))
        dx = x - cx
        dy = y - cy
        if dx * dx + dy * dy > rounded_radius * rounded_radius:
            return (0, 0, 0, 0)

    # Geometric G stroke: M54 24V10H10v44h44V32H39, stroke-width=5.2 (half=2.6), square caps, miter joins
    if (
        (51.4 <= x <= 56.6 and 7.4 <= y <= 26.6)
        or (7.4 <= x <= 56.6 and 7.4 <= y <= 12.6)
        or (7.4 <= x <= 12.6 and 7.4 <= y <= 56.6)
        or (7.4 <= x <= 56.6 and 51.4 <= y <= 56.6)
        or (51.4 <= x <= 56.6 and 29.4 <= y <= 56.6)
        or (36.4 <= x <= 56.6 and 29.4 <= y <= 34.6)
    ):
        return (*INK, 255)

    # Keyhole circle: cx=32, cy=29.5, r=3.2
    kx = x - 32.0
    ky = y - 29.5
    if kx * kx + ky * ky <= 3.2 * 3.2:
        return (*INK, 255)

    # Keyhole trapezoid: (30.2,31.5) -> (29,37.5) -> (35,37.5) -> (33.8,31.5)
    if 31.5 <= y <= 37.5:
        half_w = 1.8 + (y - 31.5) * 0.2
        if abs(x - 32.0) <= half_w:
            return (*INK, 255)

    # Crimson diamond: (32,18), (46,32), (32,46), (18,32)
    if abs(x - 32.0) + abs(y - 32.0) <= 14.0:
        return (*DIAMOND, 255)

    return (*BG, 255)


def render_rgba(size: int, rounded_radius: float = 13.5, supersample: int = 4) -> bytes:
    """Render size x size RGBA bytes with adaptive supersampling for crisp edges."""
    scale = 64.0 / size
    offsets = [(i + 0.5) / supersample for i in range(supersample)]
    inv_n = 1.0 / (supersample * supersample)
    out = bytearray(size * size * 4)

    idx = 0
    for py in range(size):
        y0 = py * scale
        y1 = (py + 1) * scale
        for px in range(size):
            x0 = px * scale
            x1 = (px + 1) * scale
            # Fast corner check: if all 4 pixel corners + center agree, skip supersampling
            c0 = sample_logo(x0, y0, rounded_radius)
            c1 = sample_logo(x1, y0, rounded_radius)
            c2 = sample_logo(x0, y1, rounded_radius)
            c3 = sample_logo(x1, y1, rounded_radius)
            if c0 == c1 == c2 == c3:
                cc = sample_logo((x0 + x1) * 0.5, (y0 + y1) * 0.5, rounded_radius)
                if cc == c0:
                    out[idx] = c0[0]
                    out[idx + 1] = c0[1]
                    out[idx + 2] = c0[2]
                    out[idx + 3] = c0[3]
                    idx += 4
                    continue

            # Premultiplied alpha supersampling along edges
            sr = sg = sb = sa = 0.0
            for oy in offsets:
                sy = y0 + oy * scale
                for ox in offsets:
                    r, g, b, a = sample_logo(x0 + ox * scale, sy, rounded_radius)
                    af = a / 255.0
                    sr += r * af
                    sg += g * af
                    sb += b * af
                    sa += af
            sa *= inv_n
            if sa > 1e-6:
                out[idx] = min(255, int(round((sr * inv_n) / sa)))
                out[idx + 1] = min(255, int(round((sg * inv_n) / sa)))
                out[idx + 2] = min(255, int(round((sb * inv_n) / sa)))
                out[idx + 3] = min(255, int(round(sa * 255.0)))
            else:
                out[idx] = out[idx + 1] = out[idx + 2] = out[idx + 3] = 0
            idx += 4
    return bytes(out)


def png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def encode_png(size: int, rgba: bytes) -> bytes:
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter type None
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=9)
    return b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")


def encode_ico(png_by_size: dict[int, bytes]) -> bytes:
    sizes = sorted(png_by_size.keys())
    header = struct.pack("<HHH", 0, 1, len(sizes))
    entries = bytearray()
    payload = bytearray()
    offset = 6 + 16 * len(sizes)
    for sz in sizes:
        data = png_by_size[sz]
        dim = 0 if sz >= 256 else sz
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        payload.extend(data)
        offset += len(data)
    return header + bytes(entries) + bytes(payload)


def encode_icns(png_by_size: dict[int, bytes]) -> bytes:
    # Modern PNG-inside-ICNS chunks supported by macOS 10.7+ & electron-builder
    mapping = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
        (b"ic10", 1024),
    ]
    body = bytearray()
    for tag, sz in mapping:
        data = png_by_size[sz]
        body.extend(tag)
        body.extend(struct.pack(">I", 8 + len(data)))
        body.extend(data)
    return b"icns" + struct.pack(">I", 8 + len(body)) + bytes(body)


def main() -> None:
    root = Path(__file__).resolve().parents[3]
    desktop_build = root / "packages" / "desktop" / "build"
    gui_public = root / "packages" / "gui" / "public"
    desktop_build.mkdir(parents=True, exist_ok=True)
    gui_public.mkdir(parents=True, exist_ok=True)

    rounded_sizes = [16, 32, 48, 64, 128, 256, 512, 1024]
    pngs: dict[int, bytes] = {}
    for sz in rounded_sizes:
        ss = 4 if sz <= 256 else 2
        pngs[sz] = encode_png(sz, render_rgba(sz, rounded_radius=13.5, supersample=ss))

    (desktop_build / "icon.png").write_bytes(pngs[1024])
    (desktop_build / "icon.ico").write_bytes(encode_ico({s: pngs[s] for s in [16, 32, 48, 64, 128, 256]}))
    (desktop_build / "icon.icns").write_bytes(encode_icns(pngs))

    # GUI PWA & Apple touch icons (full-bleed square for apple-touch-icon, rounded for icon-512)
    (gui_public / "icon-512.png").write_bytes(pngs[512])
    apple_180 = encode_png(180, render_rgba(180, rounded_radius=0.0, supersample=4))
    (gui_public / "apple-touch-icon.png").write_bytes(apple_180)
    print(f"Generated icons in {desktop_build} and {gui_public}")


if __name__ == "__main__":
    main()
