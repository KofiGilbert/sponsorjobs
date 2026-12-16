"""How Maud was recoloured from violet to blue (2026-12-16). Kept so the change can be redone or tuned.

Stills:  python3 recolor_maud.py still IN.webp OUT.png   (then: cwebp -q 80 -alpha_q 100 -exact OUT.png -o OUT.webp)
Clips:   python3 recolor_maud.py clip IN.webm OUT.webm   (VP9 with alpha, 24 fps, crf 34, keyframe every 128 frames)
The originals are in git history (before this commit)."""
import numpy as np

def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)

def recolor(rgba_u8, shift=-38.0, sat_gain=0.3):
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
    # weight: full on the violet band 215..300, fading out by 195 and 325; and only once
    # there is real colour (saturation ramps 0.05 -> 0.15), so the white eyes/highlights stay.
    w = smoothstep(195, 215, h) * (1 - smoothstep(300, 325, h)) * smoothstep(0.05, 0.15, s)
    h2 = (h + w * shift) % 360.0
    # gentle saturation lift that fades out as colour nears full (so already vivid lids are not pushed to pure blue)
    s2 = np.clip(s * (1 + w * sat_gain * (1 - s)), 0, 1)
    # hsv -> rgb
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
    res[..., :3][changed] = newrgb[changed]   # untouched pixels keep their exact bytes
    return res


def _clip(src, dst, crf="34"):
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
