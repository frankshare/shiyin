# -*- coding: utf-8 -*-
"""生成拾音内置壁纸（抽象雾面渐变，1920x1080 + 480x270 缩略图）。"""
import os
import numpy as np
from PIL import Image, ImageFilter

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets", "wallpapers")
os.makedirs(os.path.join(ROOT, "thumbs"), exist_ok=True)

W, H = 1920, 1080
SW, SH = 480, 270


def hexc(s):
    s = s.lstrip("#")
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


def make(name, stops, blobs, waves=None, beam=None):
    h, w = SH, SW
    yy, xx = np.mgrid[0:h, 0:w]
    xn = xx / (w - 1)
    yn = yy / (h - 1)
    img = np.zeros((h, w, 3), dtype=np.float64)

    n = len(stops) - 1
    for i in range(n):
        a, b = hexc(stops[i]), hexc(stops[i + 1])
        lo, hi = i / n, (i + 1) / n
        if i == n - 1:
            mask = (yn >= lo - 1e-9)
        else:
            mask = (yn >= lo) & (yn < hi)
        t = np.clip((yn[mask] - lo) / max(hi - lo, 1e-9), 0, 1)
        for c in range(3):
            img[..., c][mask] = a[c] + (b[c] - a[c]) * t

    # 对角方向微调，避免死板
    img += (xn[..., None] - 0.5) * 12

    # 大光斑（归一化坐标，按 16:9 修正距离）
    for (cx, cy, r, color, strength) in blobs:
        col = np.array(hexc(color), dtype=np.float64)
        d2 = ((xn - cx) * 1.72) ** 2 + (yn - cy) ** 2
        g = np.exp(-d2 / (r * r))
        g = g[..., None] * strength
        img = img * (1 - g) + col * g

    # 极光 / 雾带
    if waves:
        for (cy, amp, freq, thick, color, strength) in waves:
            col = np.array(hexc(color), dtype=np.float64)
            curve = cy + amp * np.sin((xn * freq + cy * 7) * np.pi)
            band = np.exp(-((yn - curve) ** 2) / (thick * thick))
            band = band * np.sin(np.pi * np.clip(xn * 1.1, 0, 1)) ** 2
            band = band[..., None] * strength
            img = img * (1 - band) + col * band

    # 光束
    if beam:
        cx, width, color, strength = beam
        col = np.array(hexc(color), dtype=np.float64)
        g = np.exp(-((xn - cx) ** 2) / (width * width)) * (0.6 + 0.4 * yn)
        g = g[..., None] * strength
        img = img * (1 - g) + col * g

    img = np.clip(img, 0, 255).astype(np.uint8)
    im = Image.fromarray(img).filter(ImageFilter.GaussianBlur(4))
    im = im.resize((W, H), Image.LANCZOS)

    arr = np.asarray(im).astype(np.float32)
    # 细腻噪点，去掉色带
    noise = np.asarray(Image.effect_noise((W, H), 9).convert("L"), dtype=np.float32)[..., None]
    arr = np.clip(arr + (noise - 128) * 0.10, 0, 255)
    # 暗角
    yy2, xx2 = np.mgrid[0:H, 0:W]
    nx = xx2 / (W - 1) - 0.5
    ny = yy2 / (H - 1) - 0.5
    vig = np.clip(1.22 - 1.15 * (nx * nx + ny * ny) ** 0.75, 0.55, 1.0)[..., None]
    arr = np.clip(arr * vig, 0, 255).astype(np.uint8)

    full = Image.fromarray(arr)
    full.save(os.path.join(ROOT, name + ".jpg"), quality=90, optimize=True, progressive=True)
    thumb = full.resize((640, 360), Image.LANCZOS)
    thumb.save(os.path.join(ROOT, "thumbs", name + ".jpg"), quality=86, optimize=True)
    print("made", name)


# 1. 极夜极光：深海军蓝 + 翡翠极光
make(
    "aurora",
    ["#060a14", "#0a1424", "#0c1e2c", "#070d18"],
    [
        (0.24, 0.30, 0.42, "#1fb894", 0.42),
        (0.72, 0.20, 0.34, "#6c5bd6", 0.40),
        (0.54, 0.62, 0.50, "#1c4f9c", 0.30),
        (0.10, 0.82, 0.35, "#0e5c6a", 0.28),
    ],
    waves=[
        (0.34, 0.055, 1.6, 0.055, "#38d6ae", 0.65),
        (0.43, 0.070, 1.2, 0.050, "#4f8de0", 0.45),
        (0.24, 0.040, 2.1, 0.035, "#8a6ee8", 0.35),
    ],
)

# 2. 雾林晨霭：墨绿 + 暖阳
make(
    "forest",
    ["#050d0b", "#0a1a14", "#0e2419", "#060f0c"],
    [
        (0.72, 0.36, 0.30, "#d9a86a", 0.42),
        (0.30, 0.55, 0.45, "#1f6b4f", 0.45),
        (0.55, 0.80, 0.40, "#0e3a30", 0.35),
    ],
    waves=[
        (0.62, 0.045, 1.4, 0.09, "#2c7d5c", 0.35),
        (0.74, 0.030, 2.0, 0.07, "#184a3a", 0.40),
    ],
    beam=(0.72, 0.16, "#f0c98c", 0.30),
)

# 3. 暮色沙丘：赭红 + 玫瑰金
make(
    "dune",
    ["#1a0f0e", "#2a1513", "#3a2018", "#1b1110"],
    [
        (0.24, 0.38, 0.34, "#d97a5a", 0.40),
        (0.70, 0.32, 0.30, "#e8b06a", 0.38),
        (0.50, 0.76, 0.36, "#7a3040", 0.32),
    ],
    waves=[
        (0.60, 0.070, 1.1, 0.10, "#c96a52", 0.28),
        (0.72, 0.055, 1.5, 0.08, "#8a3a42", 0.30),
        (0.82, 0.040, 2.0, 0.06, "#5c2530", 0.32),
    ],
)

# 4. 深海静流：靛蓝 + 青
make(
    "abyss",
    ["#040b14", "#071726", "#0a2334", "#050e1a"],
    [
        (0.30, 0.28, 0.40, "#1c6d9c", 0.38),
        (0.76, 0.50, 0.36, "#12a1a8", 0.30),
        (0.50, 0.84, 0.42, "#0a3a58", 0.32),
    ],
    waves=[
        (0.55, 0.050, 1.8, 0.045, "#2b8fb8", 0.30),
        (0.66, 0.035, 2.4, 0.035, "#3fc0c0", 0.22),
    ],
)

print("done ->", ROOT)
