"""How Maud was recoloured from violet to blue (2026-12-16, v2: a hue remap). Kept so it can be redone or tuned.

Stills:  python3 recolor_maud.py still IN.webp OUT.png   (then: cwebp -q 85 -alpha_q 100 -exact OUT.png -o OUT.webp)
Clips:   python3 recolor_maud.py clip IN.webm OUT.webm   (VP9 with alpha, 24 fps, crf 32, keyframe every 128 frames)
Run it on the ORIGINAL violet media (git history before PR #588), never on blue output.

Not a uniform hue shift: her whole body band (about 200 to 318 degrees: violet body, magenta sheen,
magenta eyelids) is compressed into the blue family around the logo hue 224
(target = 224 + (h - 262) * K), so nothing is left at violet. The pink tongue (bright, 325 to 345), the
mouth's dark inside and the clipboard (brown, and its dark violet-brown shading above 300) are left
alone; eye whites and other near-greys are protected by a saturation ramp. Magenta sheen is lightened
toward a pale blue sheen and over-vivid pixels (the eyelids) are brought down to her body's saturation.

v3 (2026-12-16): saturation raised to the logo (smax 0.62 -> 0.92, slift 0.3 -> 1.35). Before, her body
median sat ~0.61 (#5F89FB) and read lighter than the logo #1E5BFF (sat 0.88); now median #1F57FC, sat 0.87.
Owner picked this ("Option 2, logo blue")."""
import numpy as np

def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)

def recolor(rgba_u8, K=0.20, CENTER=262.0, TARGET=224.0, sheen=0.45, smax=0.92, slift=1.35):
    im = rgba_u8.astype(np.float64) / 255.0
    rgb = im[..., :3]
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn
    dd = np.where(d > 0, d, 1.0)
    h = np.where(mx == r, ((g - b) / dd) % 6.0,
         np.where(mx == g, (b - r) / dd + 2.0, (r - g) / dd + 4.0)) * 60.0
    h = np.where(d > 0, h, 0.0)
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1.0), 0.0)
    v = mx
    # the band's top end: bright pixels (her magenta sheen, eye-white shading) are taken up to ~318;
    # the pink tongue (325..345) stays pink. Dark pixels stop at ~300, so the mouth's inside and the
    # violet-brown shading on the clipboard's back (300..345, dark) keep their colour: they are not her body.
    top = 300.0 + 18.0 * smoothstep(0.55, 0.70, v)
    w = smoothstep(185, 200, h) * (1 - smoothstep(top - 8, top, h)) * smoothstep(0.05, 0.15, s)
    tgt = TARGET + (h - CENTER) * K
    h2 = (h + w * (tgt - h)) % 360.0
    # saturation: a gentle lift for the mid tones, the magenta sheen (orig. 272..300) lightened toward
    # a pale blue, and anything more vivid than her body (eyelids) eased down to it
    s2 = s * (1 + slift * (1 - s))
    s2 = s2 * (1 - sheen * smoothstep(272, 300, h))
    s2 = np.where(s2 > smax, smax + (s2 - smax) * 0.35, s2)
    s2 = np.clip(s + w * (s2 - s), 0, 1)
    hh = h2 / 60.0
    i = np.floor(hh).astype(int) % 6
    f = hh - np.floor(hh)
    p = v * (1 - s2); q = v * (1 - s2 * f); t = v * (1 - s2 * (1 - f))
    out = np.empty_like(rgb)
    for k, (R, G, B) in enumerate([(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)]):
        sel = i == k
        out[..., 0][sel] = R[sel]; out[..., 1][sel] = G[sel]; out[..., 2][sel] = B[sel]
    res = rgba_u8.copy()
    newrgb = np.clip(np.rint(out * 255.0), 0, 255).astype(np.uint8)
    changed = w > 0
    res[..., :3][changed] = newrgb[changed]
    return res

def purple_stats(rgba_u8):
    """(purple px, body px): alpha > 200, sat > 0.12; purple = hue 245..330; body = hue 180..345."""
    x = rgba_u8.astype(np.float64) / 255.0
    rgb = x[..., :3]; mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn; dd = np.where(d > 0, d, 1)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.where(mx == r, ((g - b) / dd) % 6, np.where(mx == g, (b - r) / dd + 2, (r - g) / dd + 4)) * 60
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1), 0)
    m = (rgba_u8[..., 3] > 200) & (s > 0.12)
    return int((m & (h >= 245) & (h < 330)).sum()), int((m & (h >= 180) & (h < 345)).sum())

def body_mask(rgba_u8):
    """Her body in the ORIGINAL frame: the pixels this recolour takes in full (alpha > 200)."""
    x = rgba_u8.astype(np.float64) / 255.0
    rgb = x[..., :3]; mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn; dd = np.where(d > 0, d, 1)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.where(mx == r, ((g - b) / dd) % 6, np.where(mx == g, (b - r) / dd + 2, (r - g) / dd + 4)) * 60
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1), 0)
    top = 300.0 + 18.0 * smoothstep(0.55, 0.70, mx)
    w = smoothstep(185, 200, h) * (1 - smoothstep(top - 8, top, h)) * smoothstep(0.05, 0.15, s)
    return (w > 0.5) & (rgba_u8[..., 3] > 200) & (s > 0.12)

def hue_of(rgba_u8):
    x = rgba_u8.astype(np.float64) / 255.0
    rgb = x[..., :3]; mx = rgb.max(-1); mn = rgb.min(-1); d = mx - mn; dd = np.where(d > 0, d, 1)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.where(mx == r, ((g - b) / dd) % 6, np.where(mx == g, (b - r) / dd + 2, (r - g) / dd + 4)) * 60
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1), 0)
    return h, s

def _clip(src, dst, crf="32"):
    import subprocess
    W, H = 778, 740
    dec = subprocess.Popen(["ffmpeg", "-v", "error", "-c:v", "libvpx-vp9", "-i", src, "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
                           stdout=subprocess.PIPE)
    enc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{W}x{H}", "-framerate", "24",
                            "-i", "-", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", crf, "-b:v", "0", "-g", "128",
                            "-row-mt", "1", dst], stdin=subprocess.PIPE)
    while True:
        buf = dec.stdout.read(W * H * 4)
        if len(buf) < W * H * 4:
            break
        enc.stdin.write(recolor(np.frombuffer(buf, np.uint8).reshape(H, W, 4)).tobytes())
    enc.stdin.close(); enc.wait(); dec.wait()


if __name__ == "__main__":
    import sys
    kind, src, dst = sys.argv[1:4]
    if kind == "clip":
        _clip(src, dst)
    else:
        from PIL import Image
        Image.fromarray(recolor(np.asarray(Image.open(src).convert("RGBA")))).save(dst)
